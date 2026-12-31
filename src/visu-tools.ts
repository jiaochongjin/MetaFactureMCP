/**
 * Visu 可视化原生生成工具（离线文件生成，不依赖 GUI / ScriptEngine）。
 *
 * 生成的 .export 可直接交给已有的 import_native 工具导入到 MetaFacture 工程。
 */
import * as fs from 'fs';
import * as path from 'path';
import * as crypto from 'crypto';
import { z } from 'zod';
import type { IpcResult } from './types';
import {
  buildVisuExport,
  listVisuElementTypes,
  VISU_ELEMENT_TYPE_NAMES,
  VisuElementSpec,
  VisuPageSpec,
} from './visu/generator';
import {
  AppleThemeTokens,
  appleTheme,
  getAppleDesignGuide,
} from './apple-design';
import { autoFixLayout, checkLayout, formatLayoutReport, LayoutReport } from './visu/layout';
import { captureFrameTemplate } from './visu/frame';
import { renderPageSvg } from './visu/preview';
import { getExampleNames, getExamplePage } from './visu/examples';
import {
  checkCompileCache,
  computeSyncStateHash,
  getProjectEntry,
  ProjectSyncEntry,
  SyncManifest,
  writeCompileCache,
  writeSyncManifest,
} from './visu/sync';

type ToolResponse = { content: Array<{ type: 'text'; text: string }>; isError: boolean };

interface VisuToolsDeps {
  addTool: (
    name: string,
    description: string,
    shape: Record<string, z.ZodTypeAny>,
    handler: (args: any) => Promise<ToolResponse>
  ) => void;
  workspaceDir: string;
  runProjectScript?: (
    scriptName: string,
    args: { projectFilePath: string; applicationPath?: string },
    extraParams: Record<string, string>,
    helpers: string[],
    timeoutMs?: number
  ) => Promise<IpcResult>;
}

function pyStr(value: string): string {
  return JSON.stringify(String(value)).replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
}

function pyPath(value: string): string {
  // Windows 路径含反斜杠：使用 Python 原始字符串最稳妥（路径本身不含双引号）。
  return `r"${String(value).replace(/"/g, '')}"`;
}

function pyStrArray(items: string[]): string {
  return '[' + items.map((item) => pyPath(item)).join(', ') + ']';
}

const SYNC_CACHE_VERSION = 3;

function textResponse(text: string, isError = false): ToolResponse {
  return { content: [{ type: 'text' as const, text }], isError };
}

function resolveOutputPath(outputPath: string, workspaceDir: string): string {
  const trimmed = outputPath.trim();
  if (!trimmed) throw new Error('outputPath 不能为空。');
  return path.isAbsolute(trimmed) ? trimmed : path.resolve(workspaceDir, trimmed);
}

const inputActionSchema = z.object({
  event: z
    .string()
    .optional()
    .describe('事件名，默认 OnMouseClick；也支持 OnMouseDown / OnMouseUp / OnMouseEnter / OnMouseLeave 等'),
  type: z
    .enum(['change_screen', 'open_dialog', 'write_variable', 'toggle_variable', 'st_snippet'])
    .describe(
      '动作类型：change_screen（切换页面，values.screen=目标页面名）/ open_dialog（弹窗，values.screen=页面名）/ ' +
        'write_variable（写变量/点击弹输入键盘：values.input_type 可为 Default、Edit、VisuDialogs.Numpad、VisuDialogs.Keypad；可附 min/max；默认 UseTextOutputVariable=True 会写回元素自身的 textVar 变量；显式用 VisuDialogs 对话框需应用引用 VisuDialogs 库）/ ' +
        'toggle_variable（翻转 BOOL 变量）/ st_snippet（执行 ST 代码片段，values.snippet 或 values.st_snippet）'
    ),
  values: z
    .record(z.unknown())
    .optional()
    .describe('动作参数，如 { "screen": "Visu_Axis" } / { "snippet": "GVL.bStart := TRUE;" }'),
});

const elementSchema = z.object({
  type: z.enum(VISU_ELEMENT_TYPE_NAMES),
  name: z.string().optional().describe('元件名称（可选，仅用于生成文件的可读标识）'),
  x: z.number().int().describe('左上角 X 坐标（像素）'),
  y: z.number().int().describe('左上角 Y 坐标（像素）'),
  width: z.number().int().positive().describe('宽度（像素）'),
  height: z.number().int().positive().describe('高度（像素）'),
  text: z
    .string()
    .optional()
    .describe('静态文本，或 textfield 的变量占位格式：字符串用 %s、整数/BOOL 用 %d、REAL 用 %.2f（如 "POS %.2f mm"）；不写且设置了 textVar 时默认 %s'),
  textId: z.string().optional().describe('多语言文本 ID（label / button / textfield / rectangle）'),
  textVar: z.string().optional().describe('文本变量绑定（textfield / rectangle 显示变量值）；textfield 必须同时在 text 属性写占位格式，否则运行时不会显示变量值'),
  var: z
    .string()
    .optional()
    .describe('变量绑定（lamp 颜色状态 / combobox 选中值 / image-switcher 切换 BOOL）'),
  tapVar: z.string().optional().describe('点击变量绑定（button）：按下期间写 TRUE，配合 PLC 上升沿使用；会生成运行时生效的 Visu_TapInput'),
  toggleVar: z.string().optional().describe('翻转变量绑定（button）：每次点击取反，会生成 Visu_ToggleInput；生成器会自动启用 Toggle color 变量，使 0/1 显示不同颜色'),
  toggleOn: z.string().optional().describe('toggleVar 的翻转换向初值（bool 文本，默认 False）'),
  toggleColorVar: z
    .string()
    .optional()
    .describe('button 的 Toggle color 变量：运行时 FALSE 用 fill/frame，TRUE 用 alarmFill/alarmFrame；默认填 "<toggle/tap variable>" 自动跟随 toggleVar'),
  styleRole: z.string().optional().describe('lamp 样式角色（默认 Element-Lamp-Lamp1-Green）'),
  items: z.string().optional().describe('combobox 下拉项（逗号分隔或其它模板接受的文本）'),
  fill: z.string().optional().describe('填充色：#RRGGBB / #AARRGGBB / 0x... / 整数'),
  frame: z.string().optional().describe('边框色'),
  fontColor: z.string().optional().describe('文字颜色'),
  fontName: z.string().optional().describe('字体名称（默认 Arial）'),
  fontSize: z.number().int().positive().optional().describe('字号（默认 12）'),
  hAlign: z.string().optional().describe('水平对齐 LEFT | HCENTER | RIGHT（默认 HCENTER）'),
  vAlign: z.string().optional().describe('垂直对齐 TOP | VCENTER | BOTTOM（默认 VCENTER）'),
  inputActions: z
    .array(inputActionSchema)
    .optional()
    .describe('鼠标/手势事件动作（button、label、rectangle、textfield 等支持）：切页、弹窗、写变量、翻转变量、执行 ST 片段；textfield 加 write_variable 后点击会弹输入键盘并写回 textVar 变量'),
  // rectangle / shape
  shape: z
    .enum(['rectangle', 'ellipse', 'rounded'])
    .optional()
    .describe('rectangle 元件形状：rectangle 直角矩形 / ellipse 椭圆 / rounded 圆角矩形（默认 rectangle）'),
  cornerRadius: z
    .number()
    .int()
    .min(0)
    .optional()
    .describe('rectangle(shape=rounded) 圆角半径（像素，模板默认 5）'),
  borderWidth: z.number().int().min(0).optional().describe('rectangle 边框/线宽（像素，默认 1）'),
  angle: z.number().int().optional().describe('rectangle 旋转角度（度）'),
  tooltip: z.string().optional().describe('rectangle 提示文本'),
  alarmFill: z
    .string()
    .optional()
    .describe('报警/TRUE 状态填充色（rectangle 配 colorVar 使用；button 配 toggleVar 使用，TRUE 时替代 fill）'),
  alarmFrame: z
    .string()
    .optional()
    .describe('报警/TRUE 状态边框色（rectangle 配 colorVar；button 配 toggleVar 使用，TRUE 时替代 frame）'),
  colorVar: z
    .string()
    .optional()
    .describe('rectangle 颜色切换 BOOL 变量：TRUE 时显示 alarmFill/alarmFrame，FALSE 时显示 fill/frame（做真实指示灯用）'),
  // line
  x1: z.number().int().optional().describe('line 端点 X1（相对元件包围盒，默认 0）'),
  y1: z.number().int().optional().describe('line 端点 Y1（默认 0）'),
  x2: z.number().int().optional().describe('line 端点 X2（默认 width）'),
  y2: z.number().int().optional().describe('line 端点 Y2（默认 0，即水平线）'),
  lineEndStyle: z.number().int().optional().describe('line 端点样式（0=none，1=arrow 等）'),
  // image-switcher
  imageOff: z.string().optional().describe('image-switcher 为 FALSE 时显示的 ImagePool 图片路径（如 ICONS.pump_stop）'),
  imageOn: z.string().optional().describe('image-switcher 为 TRUE 时显示的 ImagePool 图片路径（如 ICONS.pump_run）'),
  // frame (VisuFbFrame + interface template)
  frameTemplate: z
    .string()
    .optional()
    .describe('frame 类型：模板目录中的名称（如 "recipe"）或绝对 catalog JSON 路径；留空使用内置 VisuElem3DPath.ControlPanel 模板。先用 visu_capture_frame_template 从现有工程抓取自定义 Frame 模板。'),
  frameScreen: z.string().optional().describe('frame 类型：嵌入的目标页面名（覆盖模板 catalog.screen）'),
  params: z
    .record(z.union([z.string(), z.number(), z.boolean()]))
    .optional()
    .describe('frame 类型：接口参数表达式，键为接口参数名（如 { "vc": "GVL.gPanel" }），值写入 VisualElemMemberList 对应 TypeNodeIdLong 成员'),
  members: z
    .record(z.union([z.string(), z.number(), z.boolean()]))
    .optional()
    .describe('高级覆盖：按原生 VisualElemMemberList 的成员 ID 直接写值，例如 {"743958181":"GVL.xRun"}；适用于所有新增原生控件尚未提供友好别名的属性'),
});

const pageFields = {
  name: z.string().min(1).describe('可视化页面名称'),
  outputPath: z.string().min(1).describe('输出 .export 文件路径（绝对路径，或相对于工作目录的路径）'),
  parentGuid: z.string().min(1).describe('父对象（Application）的 GUID'),
  parentSvNodeGuid: z.string().optional().describe('父 SV 节点 GUID，默认与 parentGuid 相同'),
  width: z.number().int().positive().optional().describe('页面宽度（像素，默认 800）'),
  height: z.number().int().positive().optional().describe('页面高度（像素，默认 600）'),
  designTheme: z
    .enum(['apple-light', 'apple-dark', 'custom'])
    .optional()
    .default('apple-light')
    .describe('设计主题：apple-light（默认，Apple 浅色 HIG 风格）/ apple-dark（Apple 深色）/ custom（完全使用显式颜色）'),
  background: z
    .string()
    .optional()
    .describe('背景色；默认按 designTheme 取 Apple Canvas（apple-light #F5F5F7 / apple-dark #000000）'),
  guid: z.string().optional().describe('页面对象 GUID（默认自动生成）'),
  path: z.array(z.string()).optional().describe('导出 Path 数组（默认 ["Application"]）'),
  frameTemplateDir: z.string().optional().describe('自定义 Frame 模板目录（默认 <workspace>/.metafacture-visu/frames）'),
  autoFix: z.boolean().optional().describe('生成前自动消除叶控件重叠并拉回页面边界（默认 false；开启后在结果中报告 layout）'),
  strict: z.boolean().optional().describe('严格模式：布局校验存在 error 时拒绝写文件（默认 false，仅输出警告）'),
  elements: z.array(elementSchema).optional().describe('页面上的元件列表'),
};

function applyAppleThemeDefaults(
  elements: VisuElementSpec[],
  tokens: AppleThemeTokens
): VisuElementSpec[] {
  return elements.map((item) => {
    const element: VisuElementSpec = { ...item };
    if (!element.fontName) element.fontName = tokens.fontFamily;
    if (!element.fontSize) element.fontSize = tokens.bodySize;
    if (element.type === 'button') {
      if (!element.fill) element.fill = tokens.accent;
      if (!element.frame) element.frame = tokens.accent;
      if (!element.fontColor) element.fontColor = tokens.accentText;
      if (!element.fontSize) element.fontSize = 15;
      if (element.toggleVar) {
        if (!element.alarmFill) element.alarmFill = tokens.success;
        if (!element.alarmFrame) element.alarmFrame = tokens.success;
      }
    } else if (element.type === 'textfield') {
      if (!element.fill) element.fill = tokens.field;
      if (!element.frame) element.frame = tokens.border;
      if (!element.fontColor) element.fontColor = tokens.text;
    } else if (element.type === 'label') {
      const isPanel =
        !element.text && element.width >= 160 && element.height >= 80;
      if (!element.fill) {
        element.fill = isPanel ? tokens.surface : 'transparent';
      }
      if (!element.frame) {
        element.frame = isPanel ? tokens.border : 'transparent';
      }
      if (!element.fontColor) element.fontColor = tokens.text;
    } else if (element.type === 'alarm-banner') {
      if (!element.fill) element.fill = tokens.surfaceAlt;
      if (!element.frame) element.frame = tokens.danger;
      if (!element.fontColor) element.fontColor = tokens.text;
    } else if (element.type === 'rectangle') {
      if (!element.fill) element.fill = tokens.surface;
      if (!element.frame) element.frame = tokens.border;
    } else if (element.type === 'line') {
      if (!element.frame) element.frame = tokens.border;
    }
    return element;
  });
}

interface PageBuildResult {
  outputPath: string;
  name: string;
  guid: string;
  elementCount: number;
  elementIdentifiers: string[];
  bytes: number;
  designTheme: string;
  note: string;
  layout: {
    ok: boolean;
    errorCount: number;
    warningCount: number;
    autoFixed: number;
    issues: LayoutReport['issues'];
  };
}

function themedPageSpec(args: any, workspaceDir: string): { spec: VisuPageSpec; themeName?: string } {
  const themeName =
    args.designTheme === 'custom' ? undefined : args.designTheme ?? 'apple-light';
  const tokens = themeName ? appleTheme(themeName) : undefined;
  const sourceElements = (args.elements ?? []) as VisuElementSpec[];
  const themedElements = tokens ? applyAppleThemeDefaults(sourceElements, tokens) : sourceElements;
  const frameTemplateDir = args.frameTemplateDir
    ? resolveOutputPath(args.frameTemplateDir, workspaceDir)
    : path.join(workspaceDir, '.metafacture-visu', 'frames');
  const spec: VisuPageSpec = {
    name: args.name,
    width: args.width,
    height: args.height,
    background: args.background ?? tokens?.canvas,
    parentGuid: args.parentGuid,
    parentSvNodeGuid: args.parentSvNodeGuid,
    guid: args.guid,
    path: args.path,
    elements: themedElements,
    frameTemplateDir,
  };
  return { spec, themeName };
}

function buildPage(args: any, workspaceDir: string): PageBuildResult {
  const outPath = resolveOutputPath(args.outputPath, workspaceDir);
  const dir = path.dirname(outPath);
  fs.mkdirSync(dir, { recursive: true });
  const { spec, themeName } = themedPageSpec(args, workspaceDir);
  let autoFixed = 0;
  if (args.autoFix) {
    const fixed = autoFixLayout(spec);
    autoFixed = fixed.moved;
    spec.elements = fixed.spec.elements;
  }
  const report = checkLayout(spec);
  if (args.strict && report.errorCount > 0) {
    throw new Error(`布局校验未通过（strict=true）：\n${formatLayoutReport(report)}`);
  }
  const result = buildVisuExport(spec);
  fs.writeFileSync(outPath, result.xml, 'utf8');
  const autoNote = autoFixed > 0 ? `；自动修正 ${autoFixed} 处重叠` : '';
  const layoutNote = report.errorCount || report.warningCount
    ? `；布局校验 ${report.errorCount} error / ${report.warningCount} warning${autoNote}`
    : '；布局校验通过';
  return {
    outputPath: outPath,
    name: args.name,
    guid: result.guid,
    elementCount: result.elementIdentifiers.length,
    elementIdentifiers: result.elementIdentifiers,
    bytes: Buffer.byteLength(result.xml, 'utf8'),
    designTheme: themeName ?? 'custom',
    note: `下一步：用 visu_sync_pages 或 visu_batch_import 批量导入${layoutNote}`,
    layout: {
      ok: report.ok,
      errorCount: report.errorCount,
      warningCount: report.warningCount,
      autoFixed,
      issues: report.issues,
    },
  };
}

export function registerVisuTools(deps: VisuToolsDeps): void {
  const { addTool, workspaceDir } = deps;

  addTool(
    'visu_design_guide',
    '返回 Apple Design（HIG）风格 HMI 设计规范与色板，生成或改造 Visu 页面前先调用；visu_create_page_export 默认遵循该规范。',
    {},
    async () => {
      return textResponse(
        JSON.stringify(
          {
            guide: getAppleDesignGuide(),
            themes: {
              'apple-light': appleTheme('apple-light'),
              'apple-dark': appleTheme('apple-dark'),
            },
            resourceUri: 'metafacture://apple-design-guide',
          },
          null,
          2
        )
      );
    }
  );

  addTool(
    'visu_list_elements',
    '列出 Visu 原生生成器当前支持的全部元件类型、原生类名与关键能力（已覆盖 MetaFacture / CODESYS Visualization 4.2 工具箱全部控件 + rectangle/line/frame，共 50 种类型）。',
    {},
    async () => {
      return textResponse(
        JSON.stringify(
          {
            elements: listVisuElementTypes(),
            capabilities: {
              rectangle: 'VisuFbElemSimple，支持 shape=rectangle|ellipse|rounded、cornerRadius、borderWidth、angle、fill/frame/fontColor、alarmFill/alarmFrame/colorVar（BOOL 切换报警色，做真实指示灯）、inputActions',
              line: 'VisuFbElemLine，支持 x1/y1/x2/y2、fill/frame、lineEndStyle',
              frame: 'VisuFbFrame 原生 Frame + 接口模板：支持 frameTemplate（内置 control-panel 或先用 visu_capture_frame_template 抓取）、frameScreen、params（接口参数表达式）',
              layoutValidation: 'visu_check_layout / visu_create_page_export(autoFix, strict) 自动检查越界、重叠、小触摸目标、间距、对比度、文本溢出；visu_preview_svg 可离线渲染 SVG 预览',
              'image-switcher': 'VisuFbImageSwitcher，支持 var（BOOL）、imageOff/imageOn',
              inputActions:
                'button/label/rectangle/textfield 支持 inputActions：change_screen（切页面）、open_dialog、write_variable、toggle_variable、st_snippet',
              inputField:
                'textfield 默认只显示；要做可点击输入框，给 textfield 加 inputActions [{event:"OnMouseClick",type:"write_variable",values:{input_type:"VisuDialogs.Numpad",min:"",max:""}}]，并用 add_library 添加 VisuDialogs；确认后写回该元素的 textVar',
              buttonVars:
                'button.tapVar / toggleVar 会写入 ConfiguredComplexInputs（Visu_TapInput / Visu_ToggleInput），运行时真正生效；仅写旧成员不会响应',
              multiPage:
                '用 visu_create_pages_export 一次生成多个页面（含不同 GUID / outputPath）；页面跳转用原生 button（fill/frame/fontColor 可自定义 Apple 风格），并配置 inputActions [{type:"change_screen", values:{screen:"Visu_Axis"}}]',
              navigationRecipe:
                '可点击导航请用原生 button 单元件（文字内置、点击区域即整个按钮、事件写在 VisualElementInputActions）；不要用 rectangle + 覆盖 label 模拟按钮，上层 label 会挡住点击且属性面板看不到事件',
            },
            parentGuidHint: 'parentGuid 填 Application 对象 GUID，可用 list_project_objects / 取得工程结构的工具查询。',
          },
          null,
          2
        )
      );
    }
  );

  addTool(
    'visu_create_page_export',
    '离线生成一个 MetaFacture Visualization 页面的原生 .export 文件（含尺寸、背景与元件列表），生成后可用 import_native 导入工程。' +
      '默认遵循 Apple Design（HIG）风格规范：浅灰画布 #F5F5F7、白色卡片、细分隔线、单一强调色 #0071E3、44px 控件高度、Microsoft YaHei 字体；' +
      '也支持 designTheme="apple-dark" 或 "custom"。生成前建议先调用 visu_design_guide 或读取资源 metafacture://apple-design-guide。' +
      '支持基础元件（label 文本、button 按钮、lamp 指示灯、textfield 变量显示）、复杂元件（combobox / combobox-table 下拉框、alarm-banner / alarm-table 报警）、图形/媒体元件（rectangle、line、image-switcher），' +
      '以及 MetaFacture 4.2 工具箱全部原生控件：scrollbar、slider、spin-control、invisible-input、radio-button、progress-bar、checkbox、tab-control、group-box、table、' +
      'bar-display、meter-90/180/360、potentiometer-360、histogram、dip/power/push/push-switch-led/rocker/rotary-switch、trace、trend、legend-displayer、native-control、browser-control、' +
      'waiting-symbol-cube/flower、text-editor、xy-chart、path-3d、control-panel、date-range-selector、time-selector、calendar、analog-clock、datetime-picker；任意控件可用 members 按原生成员 ID 设置属性。' +
      'button 的 tapVar/toggleVar 会生成运行时生效的 ConfiguredComplexInputs；button 与 rectangle 支持 inputActions（change_screen 切页、write_variable、toggle_variable、st_snippet 等）。' +
      'parentGuid 需填 Application 对象的 GUID（可从取得工程结构的工具/对象元数据中获取）。',
    pageFields,
    async (args) => {
      const summary = buildPage(args, workspaceDir);
      return textResponse(
        JSON.stringify(
          {
            outputPath: summary.outputPath,
            guid: summary.guid,
            elementCount: summary.elementCount,
            elementIdentifiers: summary.elementIdentifiers,
            bytes: summary.bytes,
            designTheme: summary.designTheme,
            layout: summary.layout,
            designGuideUri: 'metafacture://apple-design-guide',
            note: summary.note,
          },
          null,
          2
        )
      );
    }
  );

  addTool(
    'visu_create_pages_export',
    '一次生成多个 MetaFacture Visualization 页面的原生 .export 文件（多页面 HMI 用，例如 Visu_Overview / Visu_Axis / Visu_Cylinder / Visu_Sequence / Visu_Alarms）。' +
      '父对象 GUID、设计主题在顶层统一指定，每个 page 可单独覆盖尺寸/背景/outputPath/guid/elements；生成后用 import_native 逐个导入。' +
      '页面间跳转：用原生 button 作为导航项（可设 fill/frame/fontColor/hAlign），配置 inputActions: [{type:"change_screen", values:{screen:"目标页面名"}}]；不要用 rectangle+覆盖 label 模拟按钮，上层 label 会挡住点击。',
    {
      parentGuid: z.string().min(1).describe('父对象（Application）的 GUID'),
      parentSvNodeGuid: z.string().optional().describe('父 SV 节点 GUID，默认与 parentGuid 相同'),
      designTheme: z
        .enum(['apple-light', 'apple-dark', 'custom'])
        .optional()
        .default('apple-light')
        .describe('所有页面的默认设计主题'),
      width: z.number().int().positive().optional().describe('所有页面的默认宽度（像素）'),
      height: z.number().int().positive().optional().describe('所有页面的默认高度（像素）'),
      path: z.array(z.string()).optional().describe('所有页面默认 Path 数组'),
      pages: z
        .array(
          z.object({
            name: z.string().min(1).describe('页面名称'),
            outputPath: z.string().min(1).describe('该页面 .export 输出路径'),
            width: z.number().int().positive().optional(),
            height: z.number().int().positive().optional(),
            designTheme: z.enum(['apple-light', 'apple-dark', 'custom']).optional(),
            background: z.string().optional(),
            guid: z.string().optional(),
            path: z.array(z.string()).optional(),
            elements: z.array(elementSchema).optional(),
          })
        )
        .min(1)
        .describe('页面列表'),
    },
    async (args) => {
      const results: PageBuildResult[] = [];
      for (const page of args.pages) {
        const merged = {
          ...page,
          parentGuid: args.parentGuid,
          parentSvNodeGuid: args.parentSvNodeGuid,
          designTheme: page.designTheme ?? args.designTheme ?? 'apple-light',
          width: page.width ?? args.width,
          height: page.height ?? args.height,
          path: page.path ?? args.path,
        };
        results.push(buildPage(merged, workspaceDir));
      }
      return textResponse(
        JSON.stringify(
          {
            pageCount: results.length,
            pages: results,
            designGuideUri: 'metafacture://apple-design-guide',
            note: '下一步：用 visu_sync_pages 只导入变更页面（批量脚本一次保存），或用 visu_batch_import 批量导入现有 .export',
          },
          null,
          2
        )
      );
    }
  );

  const { outputPath: _ignoredOutputPath, ...pageContentFields } = pageFields;

  addTool(
    'visu_check_layout',
    '离线视觉自动校验：检查页面越界、叶控件重叠、触摸目标过小、同行/同列控件间距、文字对比度、文本溢出估算。返回 error/warning 列表；autoFix=true 时先自动修复叶控件重叠/越界并返回修正后的 elements，可直接用于创建/同步页面。',
    {
      ...pageContentFields,
      autoFix: z.boolean().optional().describe('是否先自动修复重叠/越界（默认 false）'),
    },
    async (args) => {
      const { spec } = themedPageSpec(args, workspaceDir);
      let moved = 0;
      if (args.autoFix) {
        const fixed = autoFixLayout(spec);
        moved = fixed.moved;
        spec.elements = fixed.spec.elements;
      }
      const report = checkLayout(spec);
      return textResponse(
        JSON.stringify(
          {
            ok: report.ok,
            errorCount: report.errorCount,
            warningCount: report.warningCount,
            autoFixed: moved,
            issues: report.issues,
            fixedElements: args.autoFix ? spec.elements : undefined,
          },
          null,
          2
        )
      );
    }
  );

  addTool(
    'visu_preview_svg',
    '把页面规格离线渲染为 SVG 预览图（白卡片/按钮/文本/控件/Frame 占位），无需打开 MetaFacture 即可快速检查布局与配色；输出文件可用浏览器/图片查看器打开。',
    {
      ...pageContentFields,
      outputPath: z.string().min(1).describe('预览 SVG 输出路径（绝对路径或相对 workspace）'),
      autoFix: z.boolean().optional().describe('预览前自动修复重叠/越界（默认 false）'),
    },
    async (args) => {
      const { spec } = themedPageSpec(args, workspaceDir);
      if (args.autoFix) spec.elements = autoFixLayout(spec).spec.elements;
      const report = checkLayout(spec);
      const svg = renderPageSvg(spec);
      const outPath = resolveOutputPath(args.outputPath, workspaceDir);
      fs.mkdirSync(path.dirname(outPath), { recursive: true });
      fs.writeFileSync(outPath, svg, 'utf8');
      return textResponse(
        JSON.stringify(
          {
            svgPath: outPath,
            bytes: Buffer.byteLength(svg, 'utf8'),
            width: spec.width ?? 800,
            height: spec.height ?? 600,
            elementCount: (spec.elements ?? []).length,
            layout: { ok: report.ok, errorCount: report.errorCount, warningCount: report.warningCount, issues: report.issues },
          },
          null,
          2
        )
      );
    }
  );

  addTool(
    'visu_capture_frame_template',
    '从现有工程的 .export / object XML 中抓取一个原生 VisuFbFrame（含接口参数），生成可复用的 Frame 模板（.xml.tmpl + .json），之后在页面 elements 里用 type="frame" + frameTemplate="<名称>" + params="{...}" 渲染。这是原生 Frame + 接口模板能力；无现成 Frame 时可用内置 control-panel 模板。',
    {
      exportPath: z.string().min(1).describe('含 VisuFbFrame 的 .export / object XML 文件路径（绝对或相对 workspace）'),
      templateName: z.string().min(1).describe('模板名称（写入 <workspace>/.metafacture-visu/frames/<名称>.json 与 .xml.tmpl）'),
      outDir: z.string().optional().describe('输出目录（默认 <workspace>/.metafacture-visu/frames）'),
    },
    async (args) => {
      const exportPath = resolveOutputPath(args.exportPath, workspaceDir);
      const outDir = args.outDir
        ? resolveOutputPath(args.outDir, workspaceDir)
        : path.join(workspaceDir, '.metafacture-visu', 'frames');
      const captured = captureFrameTemplate(exportPath, args.templateName, outDir);
      return textResponse(
        JSON.stringify(
          {
            templateName: args.templateName,
            catalogPath: captured.catalogPath,
            templatePath: captured.templatePath,
            screen: captured.catalog.screen,
            params: captured.catalog.params,
            usage: 'elements: [{ type:"frame", x, y, width, height, frameTemplate:"' + args.templateName + '", params:{...} }]',
            note: '捕获成功；用 visu_check_layout / visu_preview_svg 先验证，再用 visu_sync_pages 导入。',
          },
          null,
          2
        )
      );
    }
  );

  const syncPageSchema = z.object({
    name: z.string().min(1).describe('页面名称（同时作为工程对象名和增量缓存键）'),
    outputPath: z.string().min(1).describe('该页面 .export 输出路径'),
    width: z.number().int().positive().optional(),
    height: z.number().int().positive().optional(),
    designTheme: z.enum(['apple-light', 'apple-dark', 'custom']).optional(),
    background: z.string().optional(),
    guid: z.string().optional().describe('可选固定 GUID；省略时沿用 manifest 里上一次生成的 GUID'),
    path: z.array(z.string()).optional(),
    autoFix: z.boolean().optional(),
    strict: z.boolean().optional(),
    elements: z.array(elementSchema).optional(),
  });

  addTool(
    'visu_sync_pages',
    '高性能多页增量同步（推荐替代逐页 import_native）：按页面规格哈希只重新生成/导入变更页，未变更页直接跳过；所有变更页在一次脚本/一次保存内自动删除同名旧 Visu 对象后批量导入（visu_batch_apply，无需人工确认“对象已存在”模态框），并可连续编译。支持 removePageNames 删除旧页、importPages=false 只生成导出、force=true 强制重建；返回 changed/skipped/imported/compile/elapsedMs 与估算省下的调用次数。修改多页 HMI 时效率可达逐页调用的 10-100 倍。',
    {
      projectFilePath: z.string().describe('工程文件路径（.approj / .mtproj / .project），绝对路径或相对 workspace'),
      applicationPath: z.string().optional().describe('仅多设备工程需要：指定应用路径/设备名/应用名'),
      parentGuid: z.string().min(1).describe('父对象（Application）的 GUID'),
      parentObjectPath: z.string().optional().default('Application').describe('导入/删除父对象路径（默认 Application）'),
      designTheme: z.enum(['apple-light', 'apple-dark', 'custom']).optional().default('apple-light'),
      width: z.number().int().positive().optional(),
      height: z.number().int().positive().optional(),
      path: z.array(z.string()).optional(),
      autoFix: z.boolean().optional().describe('所有页面默认开启自动修复（页面可单独覆盖）'),
      strict: z.boolean().optional().describe('所有页面默认开启严格布局校验'),
      pages: z.array(syncPageSchema).min(1).describe('页面规格列表（与 visu_create_pages_export 相同）'),
      removePageNames: z.array(z.string()).optional().describe('额外从父对象删除的旧 Visu 页面名（本次要导入的同名页面会自动先删除，无需在此重复列出）'),
      importPages: z.boolean().optional().default(true).describe('是否批量导入变更页（false=只生成导出文件，不访问 IDE）'),
      force: z.boolean().optional().describe('忽略缓存强制重新生成并导入全部页面'),
      manifestPath: z.string().optional().describe('增量缓存 manifest 路径（默认 <workspace>/.metafacture-visu/sync-manifest.json）'),
      compile: z
        .boolean()
        .optional()
        .describe(
          '批量导入成功后调用 compile_project 编译。开启编译缓存：若页面状态与上次成功编译一致且工程文件未被修改，直接复用上次编译结果（compile.cached=true），不再启动全量编译；`compile:false` 用于快速迭代，最后统一传 true 编译。'
        ),
      timeoutMs: z.number().int().positive().optional().describe('批量导入/编译脚本超时（毫秒，默认 600000）'),
    },
    async (args) => {
      const started = Date.now();
      const projectAbs = resolveOutputPath(args.projectFilePath, workspaceDir);
      const manifestPath = args.manifestPath
        ? resolveOutputPath(args.manifestPath, workspaceDir)
        : path.join(workspaceDir, '.metafacture-visu', 'sync-manifest.json');
      let manifest: SyncManifest = { version: 1, projects: {} };
      if (fs.existsSync(manifestPath)) {
        try {
          const parsed = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
          if (parsed && typeof parsed === 'object') manifest = parsed;
        } catch {
          manifest = { version: 1, projects: {} };
        }
      }
      const projectEntry: ProjectSyncEntry = getProjectEntry(manifest, projectAbs);
      const generateStarted = Date.now();

      const changed: PageBuildResult[] = [];
      const changedMeta: Array<{ name: string; outputPath: string; hash: string }> = [];
      const skipped: Array<{ name: string; outputPath: string; reason: string }> = [];
      const importPaths: string[] = [];
      const pagesToImport: Array<{ name: string; hash: string }> = [];
      const layoutWarnings: Array<{ name: string; errors: number; warnings: number }> = [];
      const doImport = args.importPages !== false;

      for (const page of args.pages) {
        const merged: any = {
          ...page,
          parentGuid: args.parentGuid,
          designTheme: page.designTheme ?? args.designTheme ?? 'apple-light',
          width: page.width ?? args.width,
          height: page.height ?? args.height,
          path: page.path ?? args.path,
          autoFix: page.autoFix ?? args.autoFix,
          strict: page.strict ?? args.strict,
        };
        const existing = projectEntry.pages[page.name];
        if (!merged.guid && existing?.guid) merged.guid = existing.guid;
        if (!merged.parentGuid) throw new Error(`页面 ${page.name} 缺少 parentGuid。`);
        const outPath = resolveOutputPath(page.outputPath, workspaceDir);
        merged.outputPath = outPath;
        const hashInput = { ...merged, guid: undefined };
        const hash = crypto
          .createHash('sha256')
          .update(JSON.stringify({ v: SYNC_CACHE_VERSION, page: hashInput }))
          .digest('hex')
          .slice(0, 24);
        const exportExists = fs.existsSync(outPath);
        const upToDate = !args.force && existing && existing.hash === hash && exportExists;
        const needsImport = doImport && (!upToDate || !existing.imported);

        if (!upToDate) {
          const built = buildPage(merged, workspaceDir);
          changed.push(built);
          changedMeta.push({ name: built.name, outputPath: built.outputPath, hash });
          if (built.layout.errorCount || built.layout.warningCount) {
            layoutWarnings.push({ name: built.name, errors: built.layout.errorCount, warnings: built.layout.warningCount });
          }
          projectEntry.pages[page.name] = {
            hash,
            guid: built.guid,
            outputPath: built.outputPath,
            bytes: built.bytes,
            elementCount: built.elementCount,
            imported: false,
          };
          if (doImport) {
            importPaths.push(built.outputPath);
            pagesToImport.push({ name: built.name, hash });
          }
        } else {
          const entry = {
            hash: existing.hash,
            guid: existing.guid,
            outputPath: existing.outputPath ?? outPath,
            bytes: existing.bytes,
            elementCount: existing.elementCount,
            imported: existing.imported,
          };
          if (needsImport) {
            importPaths.push(entry.outputPath);
            pagesToImport.push({ name: page.name, hash });
            skipped.push({ name: page.name, outputPath: entry.outputPath, reason: 'export 已是最新，仅补导入' });
          } else {
            skipped.push({ name: page.name, outputPath: entry.outputPath, reason: '未变更，跳过生成与导入' });
          }
        }
      }

      const generateMs = Date.now() - generateStarted;
      const removeNames: string[] = (args.removePageNames ?? []).filter(Boolean);
      // 同名的旧页面在导入前必须先删除：import_native 遇到同名对象会弹出
      // “要导入的一个或多个对象已存在，请选择要替换的对象”模态对话框，
      // 阻塞 ScriptEngine/IDE 自动化。显式 removePageNames 和本次要导入的
      // 页面名都纳入 DELETE_NAMES，由 visu_batch_apply 在 import_native 前删除。
      const deleteNamesBeforeImport = Array.from(
        new Set([...removeNames, ...pagesToImport.map((item) => item.name)])
      );
      let batch: { attempted: boolean; ok: boolean; deleted: number; imported: number; error?: string } = {
        attempted: false,
        ok: true,
        deleted: 0,
        imported: 0,
      };
      let compileResult: any = undefined;
      let compileCacheInfo: any = undefined;
      let batchMs = 0;
      let compileMs = 0;
      let ipcFailed = false;

      fs.mkdirSync(path.dirname(manifestPath), { recursive: true });
      if (doImport && (importPaths.length > 0 || removeNames.length > 0)) {
        if (!deps.runProjectScript) {
          throw new Error('当前运行环境未注入 runProjectScript，无法执行批量导入。');
        }
        batch.attempted = true;
        const timeout = args.timeoutMs ?? 600000;
        const batchStarted = Date.now();
        const res = await deps.runProjectScript(
          'visu_batch_apply',
          { projectFilePath: projectAbs, applicationPath: args.applicationPath },
          {
            DELETE_NAMES: pyStrArray(deleteNamesBeforeImport),
            IMPORT_FILES: pyStrArray(importPaths),
            PARENT_OBJECT_PATH: pyPath(String(args.parentObjectPath ?? 'Application')),
            SAVE_PROJECT: 'True',
          },
          ['ensure_project_open', 'find_object_by_path'],
          timeout
        );
        batchMs = Date.now() - batchStarted;
        const ok = res.success && res.output.includes('SCRIPT_SUCCESS');
        batch.ok = ok;
        // Any batch attempt (success or partial failure) invalidates the
        // previous compile cache; the next compile must run for real.
        projectEntry.compile = undefined;
        if (ok) {
          for (const item of pagesToImport) {
            const entry = projectEntry.pages[item.name];
            if (entry) {
              entry.imported = true;
              entry.importedAt = new Date().toISOString();
            }
          }
          // Removed pages must leave the manifest too, otherwise the state hash
          // and pending-verification list keep referring to deleted pages.
          for (const name of removeNames) delete projectEntry.pages[name];
          batch.imported = importPaths.length;
          // 脚本输出 ###BATCH_RESULT### {"deleted":[...],"imported":[...]}；
          // 同名旧页面也会被自动删除，优先用脚本返回的真实删除数量。
          let deletedCount = removeNames.length;
          const batchMatch = res.output.match(/###BATCH_RESULT###\s*([\s\S]*?)\s*###BATCH_RESULT_END###/);
          if (batchMatch) {
            try {
              const parsed = JSON.parse(batchMatch[1].trim());
              if (Array.isArray(parsed?.deleted)) deletedCount = parsed.deleted.length;
              else if (typeof parsed?.deleted === 'number') deletedCount = parsed.deleted;
            } catch {
              // 解析失败时保留显式删除数量
            }
          }
          batch.deleted = deletedCount;
        } else {
          ipcFailed = true;
          batch.error = res.output || res.error || 'batch import failed';
        }
      } else if (doImport && removeNames.length === 0 && pagesToImport.length === 0) {
        // Nothing to apply; keep existing flags.
      }

      const stateHash = computeSyncStateHash(projectEntry);
      if (doImport && args.compile && !ipcFailed && deps.runProjectScript) {
        const cacheCheck = checkCompileCache(projectEntry, projectAbs, stateHash, args.applicationPath);
        compileCacheInfo = { stateHash, cacheHit: cacheCheck.hit, reason: cacheCheck.reason };
        if (cacheCheck.hit) {
          projectEntry.compileCacheHits = (projectEntry.compileCacheHits ?? 0) + 1;
          compileResult = {
            ok: true,
            cached: true,
            errorCount: projectEntry.compile?.errorCount ?? 0,
            warningCount: projectEntry.compile?.warningCount ?? 0,
            errorLines: ['Errors: 0 (cached)'],
            compiledAt: projectEntry.compile?.compiledAt,
            cacheReason: cacheCheck.reason,
          };
        } else {
          const compileStarted = Date.now();
          const compileRes = await deps.runProjectScript(
            'compile_project',
            { projectFilePath: projectAbs, applicationPath: args.applicationPath },
            {},
            ['ensure_project_open', 'select_application', 'find_object_by_path'],
            args.timeoutMs ?? 600000
          );
          compileMs = Date.now() - compileStarted;
          const out = compileRes.output || '';
          const errorsMatch = out.match(/^Errors:\s*(\d+)/m);
          const warningsMatch = out.match(/^Warnings:\s*(\d+)/m);
          const errors = errorsMatch ? Number(errorsMatch[1]) : -1;
          const warnings = warningsMatch ? Number(warningsMatch[1]) : -1;
          const compileOk = compileRes.success && out.includes('SCRIPT_SUCCESS') && errors === 0;
          const errorLines = out
            .split(/\r?\n/)
            .filter((line) => /error|SCRIPT_ERROR|failed/i.test(line))
            .slice(0, 20);
          compileResult = {
            ok: compileOk,
            cached: false,
            errorCount: errors,
            warningCount: warnings,
            errorLines,
            cacheMissReason: cacheCheck.reason,
          };
          projectEntry.compileRuns = (projectEntry.compileRuns ?? 0) + 1;
          writeCompileCache(projectEntry, projectAbs, stateHash, args.applicationPath, compileOk, errors, warnings, compileMs);
          if (!compileOk) ipcFailed = true;
        }
      }

      writeSyncManifest(manifestPath, manifest);

      const elapsedMs = Date.now() - started;
      const estimatedSavedCalls = skipped.filter((s) => s.reason.includes('跳过')).length + Math.max(0, changed.length - 1);
      const pendingVerificationPages = Object.entries(projectEntry.pages)
        .filter(([, page]) => page.imported === true && page.verifiedHash !== page.hash)
        .map(([name]) => name)
        .sort();
      const payload = {
        ok: !ipcFailed,
        projectFilePath: projectAbs,
        totalPages: args.pages.length,
        changed: changed.map((p) => p.name),
        skipped,
        removed: removeNames,
        imported: batch.imported,
        batchApply: batch.attempted ? { ok: batch.ok, deleted: batch.deleted, imported: batch.imported } : { skipped: true },
        compile: compileResult,
        compileCache: compileCacheInfo,
        pendingVerificationPages,
        layoutWarnings,
        manifestPath,
        elapsedMs,
        timings: { generateMs, batchMs, compileMs, totalMs: elapsedMs },
        estimatedSavedCalls,
        pages: changed.map((p, i) => ({
          name: p.name,
          outputPath: p.outputPath,
          guid: p.guid,
          elementCount: p.elementCount,
          bytes: p.bytes,
          layout: { ok: p.layout.ok, errorCount: p.layout.errorCount, warningCount: p.layout.warningCount, autoFixed: p.layout.autoFixed },
        })),
        note: ipcFailed
          ? '存在失败项：见 batchApply.error / compile.errorLines；缓存已保存，重试时只会处理未导入/失败页面。'
          : '增量同步完成；未变更页面已跳过。',
      };
      const text = JSON.stringify(payload, null, 2);
      return textResponse(ipcFailed ? `同步存在失败：\n${text}\n\n${batch.error ?? ''}` : text, ipcFailed);
    }
  );

  addTool(
    'visu_examples',
    '标准 Visu 示例库：action=list 列出全部示例；action=get + name 返回可直接传给 visu_sync_pages / visu_create_page_export 的页面规格（overview 总览、axis 轴控含完整输入动作字段、frame 原生 Frame+接口模板、alarm 报警）。所有示例遵循 Apple 浅色 HIG 并通过布局校验。',
    {
      action: z.enum(['list', 'get']).optional().default('list'),
      name: z.string().optional().describe('示例名：overview | axis | frame | alarm'),
    },
    async (args: { action?: string; name?: string }) => {
      const action = args.action ?? 'list';
      if (action === 'list') {
        return textResponse(
          JSON.stringify(
            {
              examples: getExampleNames().map((name) => {
                const p = getExamplePage(name);
                const rep = checkLayout({ ...p, width: p.width ?? 800, height: p.height ?? 600 });
                return { name, pageName: p.name, width: p.width, height: p.height, elementCount: (p.elements ?? []).length, layoutOk: rep.ok, errors: rep.errorCount, warnings: rep.warningCount };
              }),
            },
            null,
            2
          )
        );
      }
      if (!args.name) throw new Error('action=get 需要提供 name。');
      return textResponse(JSON.stringify(getExamplePage(args.name), null, 2));
    }
  );
}
