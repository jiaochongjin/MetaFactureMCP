/**
 * Visu 原生 XML 生成器。
 *
 * 依据 MetaFacture / CODESYS Visualization 的 IArchivable 原生 XML 格式，
 * 把页面描述（尺寸、背景、元件列表）渲染为可直接交给 import_native 的 .export 文本。
 * 模板与元件成员 ID 来自开源项目 cds-text-sync（MIT）抓取的 CODESYS 原生片段。
 */
import * as fs from 'fs';
import * as path from 'path';
import * as crypto from 'crypto';

export const VISU_ELEMENT_TYPE_NAMES = [
  // original cds-text-sync core types
  'label',
  'button',
  'lamp',
  'textfield',
  'combobox',
  'alarm-banner',
  'rectangle',
  'line',
  'image-switcher',
  // Common Controls (remaining toolbox items)
  'scrollbar',
  'slider',
  'spin-control',
  'invisible-input',
  'radio-button',
  'combobox-table',
  'progress-bar',
  'checkbox',
  'tab-control',
  'group-box',
  'table',
  // Alarm Manager + Measurement Controls
  'alarm-table',
  'bar-display',
  'meter-90',
  'meter-180',
  'meter-360',
  'potentiometer-360',
  'histogram',
  // Lamps / Switches / Bitmaps (remaining toolbox items)
  'dip-switch',
  'power-switch',
  'push-switch',
  'push-switch-led',
  'rocker-switch',
  'rotary-switch',
  // Special Controls
  'trace',
  'trend',
  'legend-displayer',
  'native-control',
  'browser-control',
  'waiting-symbol-cube',
  'waiting-symbol-flower',
  'text-editor',
  'xy-chart',
  'path-3d',
  'control-panel',
  // Native Frame + interface template (VisuFbFrame)
  'frame',
  // Date/Time Controls
  'date-range-selector',
  'time-selector',
  'calendar',
  'analog-clock',
  'datetime-picker',
] as const;

export type VisuElementType = (typeof VISU_ELEMENT_TYPE_NAMES)[number];

export type VisuShape = 'rectangle' | 'ellipse' | 'rounded';

export interface VisuInputAction {
  /** Event name, default OnMouseClick. */
  event?: string;
  /** change_screen | open_dialog | write_variable | toggle_variable | st_snippet */
  type: string;
  values?: Record<string, unknown>;
}

export interface VisuElementSpec {
  type: VisuElementType;
  name?: string;
  x: number;
  y: number;
  width: number;
  height: number;
  text?: string;
  textId?: string;
  textVar?: string;
  var?: string;
  tapVar?: string;
  toggleVar?: string;
  toggleOn?: string;
  /** Button Toggle color variable; default '<toggle/tap variable>' when toggleVar is set. */
  toggleColorVar?: string;
  styleRole?: string;
  items?: string;
  fill?: string;
  frame?: string;
  fontColor?: string;
  fontName?: string;
  fontSize?: number;
  hAlign?: string;
  vAlign?: string;
  inputActions?: VisuInputAction[];
  // rectangle (VisuFbElemSimple)
  shape?: VisuShape;
  cornerRadius?: number;
  borderWidth?: number;
  angle?: number;
  tooltip?: string;
  alarmFill?: string;
  alarmFrame?: string;
  /** BOOL variable: while TRUE the shape uses alarmFill/alarmFrame instead of fill/frame. */
  colorVar?: string;
  // line (VisuFbElemLine)
  x1?: number;
  y1?: number;
  x2?: number;
  y2?: number;
  lineEndStyle?: number;
  // image-switcher (VisuFbImageSwitcher)
  imageOff?: string;
  imageOn?: string;
  // Native Frame element (VisuFbFrame + interface parameters)
  /** Captured frame catalog path/name. Omit to use built-in control-panel frame. */
  frameTemplate?: string;
  /** Target visualization shown inside the frame (overrides catalog.screen). */
  frameScreen?: string;
  /** Interface parameter values, e.g. { vc: "GVL.gPanel" }. */
  params?: Record<string, string | number | boolean>;
  /** Escape hatch for any native element: raw VisualElemMemberList overrides keyed by member id. */
  members?: Record<string, string | number | boolean>;
}

export interface VisuPageSpec {
  name: string;
  width?: number;
  height?: number;
  background?: string;
  parentGuid: string;
  parentSvNodeGuid?: string;
  guid?: string;
  path?: string[];
  timestamp?: number;
  elements?: VisuElementSpec[];
  /** Directory containing captured frame templates (<name>.json + <name>.xml.tmpl). */
  frameTemplateDir?: string;
}

export interface VisuExportResult {
  xml: string;
  guid: string;
  elementIdentifiers: string[];
}

interface CatalogParam {
  member_id?: number;
  kind?: string;
  geometry?: boolean;
}

interface FrameCatalogParam {
  name?: string;
  member_id?: number;
  iec_type?: string;
  default?: string;
  description?: string;
}

interface Catalog {
  type: string;
  visualElementTypeName: string;
  golden_template: string;
  /** Frame catalog: target visualization shown by VisuFbFrame. */
  screen?: string;
  /** Frame catalog: absolute/relative path resolved by caller when not built-in. */
  __baseDir?: string;
  params?: Record<string, CatalogParam> | FrameCatalogParam[];
  template_params?: Record<string, { param?: string; default?: string }>;
  themeable_colors?: Record<string, { member_id?: number; default_signed?: number; canonical_name?: string }>;
  shape_variants?: Record<string, string>;
  default_shape?: string;
}

const MEMBER_TYPE = '{c694e3a2-5c0b-4177-ab35-cb06bd5a6a02}';
const VISU_ELEMENT_LIST_START =
  '<List Name="VisualElementList" Type="{ef9d0b20-c96e-48db-b361-2ded4063150e}">';
const FONT_COLOR_MEMBER_ID = '663104332';

/** XML 文本转义（对应 cds-text-sync 的 Markup.Escape）。 */
export function xmlEscape(value: string): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function templatesDir(): string {
  return path.join(__dirname, 'templates');
}

function catalogDir(): string {
  return path.join(__dirname, 'catalog');
}

let templateCache: Map<string, string> | null = null;
let catalogCache: Map<string, Catalog> | null = null;

function readTemplateFile(templatePath: string): string {
  if (!templateCache) templateCache = new Map();
  const cached = templateCache.get(templatePath);
  if (cached !== undefined) return cached;
  // Templates are embedded as XML fragments (including captured VisuFbFrame
  // templates). Strip BOM and any XML declaration so they never inject a second
  // `<?xml ...?>` inside an export; CODESYS rejects that with an XML parse error.
  const text = fs
    .readFileSync(templatePath, 'utf8')
    .replace(/^\uFEFF/, '')
    .replace(/^\s*<\?xml[^>]*\?>\s*/, '');
  templateCache.set(templatePath, text);
  return text;
}

function readTemplate(name: string): string {
  return readTemplateFile(path.join(templatesDir(), name));
}

/** Resolve one frame template catalog: built-in, dir/<name>.json, or absolute catalog path. */
export function readFrameCatalog(templateRef: string | undefined, baseDir?: string): { catalog: Catalog; templatePath: string } {
  if (!templateRef) {
    return {
      catalog: readCatalog('frame'),
      templatePath: path.join(templatesDir(), readCatalog('frame').golden_template),
    };
  }
  const candidates: string[] = [];
  if (path.isAbsolute(templateRef)) candidates.push(templateRef);
  if (baseDir) {
    candidates.push(path.join(baseDir, templateRef));
    candidates.push(path.join(baseDir, `${templateRef}.json`));
  }
  candidates.push(path.join(catalogDir(), templateRef.endsWith('.json') ? templateRef : `${templateRef}.json`));
  const catalogPath = candidates.find((p) => fs.existsSync(p));
  if (!catalogPath) {
    throw new Error(`Frame template not found: ${templateRef}. Capture one first with visu_capture_frame_template or pass a valid frameTemplate path.`);
  }
  const catalog = JSON.parse(fs.readFileSync(catalogPath, 'utf8')) as Catalog;
  if (catalog.visualElementTypeName !== 'VisuFbFrame') {
    throw new Error(`Frame template catalog ${catalogPath} is not a VisuFbFrame catalog.`);
  }
  const resolvedTemplate = path.isAbsolute(catalog.golden_template)
    ? catalog.golden_template
    : path.join(path.dirname(catalogPath), catalog.golden_template);
  if (!fs.existsSync(resolvedTemplate)) {
    throw new Error(`Frame template XML missing: ${resolvedTemplate}`);
  }
  return { catalog, templatePath: resolvedTemplate };
}

function readCatalog(type: VisuElementType): Catalog {
  if (!catalogCache) catalogCache = new Map();
  const cached = catalogCache.get(type);
  if (cached) return cached;
  const raw = fs.readFileSync(path.join(catalogDir(), `${type}.json`), 'utf8');
  const catalog = JSON.parse(raw) as Catalog;
  catalogCache.set(type, catalog);
  return catalog;
}

const VISU_ELEMENT_TYPES: VisuElementType[] = [...VISU_ELEMENT_TYPE_NAMES];

/** 可用元件类型与对应的原生元素类名。 */
export function listVisuElementTypes(): Array<{ type: VisuElementType; typeName: string }> {
  return VISU_ELEMENT_TYPES.map((type) => ({ type, typeName: readCatalog(type).visualElementTypeName }));
}

/**
 * 解析颜色：支持 #RRGGBB / #AARRGGBB / 0x... / 十进制有符号整数；输出无符号 uint32 字符串。
 * 与 cds-text-sync ElementTemplates.ParseColor 等价。
 */
export function parseColorUint(input: string | undefined, fallbackSigned: number): string {
  if (input === undefined || input === null || String(input).trim() === '') {
    return (fallbackSigned >>> 0).toString();
  }
  const text = String(input).trim();
  if (text.toLowerCase() === 'transparent') return '0';
  let raw = text;
  let prefixed = false;
  if (raw.startsWith('#')) raw = raw.slice(1);
  else if (/^0x/i.test(raw)) {
    raw = raw.slice(2);
    prefixed = true;
  }
  const isHex = prefixed || text.startsWith('#') || raw.length === 6 || raw.length === 8;
  if (isHex) {
    if (!/^[0-9a-fA-F]+$/.test(raw) || (raw.length !== 6 && raw.length !== 8)) {
      throw new Error(`Invalid color value: ${input}`);
    }
    let color = parseInt(raw, 16) >>> 0;
    if (raw.length <= 6) color = (color | 0xff000000) >>> 0;
    return color.toString();
  }
  if (/^-?\d+$/.test(text)) return (Number(text) >>> 0).toString();
  throw new Error(`Invalid color value: ${input}`);
}

function toSignedInt32(uintValue: string): string {
  return (Number(uintValue) | 0).toString();
}

function fontColorStruct(signed: string): string {
  // 与模板缩进无强耦合，只要节点顺序与成员 ID 正确即可
  return (
    `<Single Type="${MEMBER_TYPE}" Method="IArchivable">\n` +
    `                <Single Name="Id" Type="long">${FONT_COLOR_MEMBER_ID}</Single>\n` +
    `                <List Name="Value" Type="System.Collections.ArrayList">\n` +
    `                  <Single Type="{fa491db2-51ff-4bc1-9cd0-ce8c94ff6216}" Method="IArchivable">\n` +
    `                    <Single Name="Color" Type="int">${signed}</Single>\n` +
    `                    <Single Name="CanonicalName" Type="string">Font-Default-Color</Single>\n` +
    `                  </Single>\n` +
    `                </List>\n` +
    `              </Single>`
  );
}

/** 把指定成员（标量 uint 或 NamedColor 列表）替换为标量 uint，解除 Flat 样式角色对该显式颜色的覆盖。 */
function replaceColorMember(fragment: string, memberId: string, colorUint: string): string {
  const re = new RegExp(
    `(<Single Type="${MEMBER_TYPE.replace(/[{}]/g, '\\$&')}" Method="IArchivable">\\s*` +
    `<Single Name="Id" Type="long">${memberId}</Single>\\s*)` +
    `(?:<Single Name="Value" Type="(?:uint|int)">[^<]*</Single>|<List Name="Value"[\\s\\S]*?</List>)` +
    `(\\s*</Single>)`
  );
  return fragment.replace(re, (_m, a: string, b: string) => a + `<Single Name="Value" Type="uint">${colorUint}</Single>` + b);
}

/** 显式设置字体颜色时，断开 3729828405 字体样式中的 NamedColor 样式角色链接，改用 ExplicitColor。 */
function unlinkFontColor(fragment: string, signedColor: string): string {
  let out = fragment.replace(
    /(<Single Name="ExplicitColor" Type="int">)-?\d+(<\/Single>)/g,
    (_m, a: string, b: string) => a + signedColor + b
  );
  const named = /<Single Name="NamedColor" Type="\{fa491db2-51ff-4bc1-9cd0-ce8c94ff6216\}" Method="IArchivable">\s*<Single Name="Color" Type="int">-?\d+<\/Single>\s*<Single Name="CanonicalName" Type="string">[^<]*<\/Single>\s*<\/Single>/g;
  return out.replace(named, '<Null Name="NamedColor" />');
}

function replacePlaceholders(fragment: string, values: Record<string, string>): string {
  let out = fragment;
  for (const [key, value] of Object.entries(values)) {
    out = out.split(`@@${key}@@`).join(value);
  }
  return out;
}

/** 把模板中形如自闭合的空 List 打开成开始/结束标签。 */
function openEmptyList(xml: string, name: string): string {
  const re = new RegExp(`(<List\\s+Name="${name}"[^>]*?)\\s*/>`, 'g');
  return xml.replace(re, '$1></List>');
}

/** 找到 <List ...> 开始标签对应的 </List> 位置（处理嵌套）。 */
function closingList(xml: string, position: number): number {
  let depth = 0;
  let pos = position;
  for (;;) {
    const open = xml.indexOf('<List', pos);
    const close = xml.indexOf('</List>', pos);
    if (close < 0) throw new Error('Malformed VisualElementList (no closing tag)');
    if (open >= 0 && open < close) {
      const end = xml.indexOf('>', open);
      if (end < 0) throw new Error('Malformed VisualElementList');
      if (xml[end - 1] !== '/') depth += 1;
      pos = open + 5;
    } else if (depth === 0) {
      return close;
    } else {
      depth -= 1;
      pos = close + 7;
    }
  }
}

function replaceMember(xml: string, memberName: string, value: string, typeName: string): string {
  const pattern = new RegExp(
    `(<Single Name="${memberName}" Type="${typeName}">)[^<]*(</Single>)`
  );
  return xml.replace(pattern, (_m, a: string, b: string) => a + value + b);
}

function readIntMember(xml: string, memberName: string): number {
  const m = xml.match(
    new RegExp(`<Single\\s+Name="${memberName}"[^>]*Type="int"[^>]*>(-?\\d+)</Single>`)
  );
  return m ? parseInt(m[1], 10) : 0;
}

function setMemberValue(xml: string, id: string, value: string): string {
  const escapedId = id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // Match scalar member values in both text form (<Single Name="Value" Type="...">x</Single>)
  // and empty self-closing form (<Single Name="Value" Type="..." />), which is how native
  // templates serialize unset strings/bools.
  const pattern = new RegExp(
    `(<Single Type="${MEMBER_TYPE.replace(/[{}]/g, '\\$&')}" Method="IArchivable">\\s*` +
      `<Single Name="Id" Type="long">${escapedId}</Single>\\s*)` +
      `<Single Name="Value" Type="([^"]+)"(?:\\s*/>|>[^<]*</Single>)` +
      `(\\s*</Single>)`
  );
  return xml.replace(
    pattern,
    (_m, head: string, valueType: string, tail: string) =>
      `${head}<Single Name="Value" Type="${valueType}">${xmlEscape(value)}</Single>${tail}`
  );
}

const CONFIGURED_INPUT_ARRAY_TYPE = '{1de566f6-72a7-494c-9353-9a418172c96e}';

function configuredInputMember(id: string, valueType: string, value: string): string {
  return (
    '                      <Single Type="' + MEMBER_TYPE + '" Method="IArchivable">\n' +
    `                        <Single Name="Id" Type="long">${id}</Single>\n` +
    `                        <Single Name="Value" Type="${valueType}">${xmlEscape(value)}</Single>\n` +
    '                      </Single>\n'
  );
}

function renderConfiguredInput(signature: string, name: string, description: string, members: string): string {
  return (
    `                <Single Type="${CONFIGURED_INPUT_ARRAY_TYPE}" Method="IArchivable">\n` +
    '                  <Null Name="DescriptionTree" />\n' +
    '                  <Single Name="VisualElemMemberList" Type="{17e26cd1-bb9b-47fe-a3d5-18fcd63b9c96}" Method="IArchivable">\n' +
    '                    <List Name="VisualElemMemberList" Type="{a4b83bea-3742-489c-9fe8-d96d68dba7ab}">\n' +
    members +
    '                    </List>\n' +
    '                  </Single>\n' +
    `                  <Single Name="SignatureName" Type="string">${signature}</Single>\n` +
    `                  <Single Name="Name" Type="string">${name}</Single>\n` +
    `                  <Single Name="Description" Type="string">${description}</Single>\n` +
    '                </Single>\n'
  );
}

/**
 * Render ConfiguredComplexInputs for button / simple elements.
 * 运行时真正让按钮的 Tap variable 生效的是这里的 Visu_TapInput 条目；只写旧成员 1647042231 在 IDE 属性里看得到、运行时却不响应。
 */
function renderConfiguredInputs(spec: VisuElementSpec): string {
  const tap = (spec.tapVar ?? '').trim();
  const toggle = (spec.toggleVar ?? '').trim();
  const open = '              <Array Name="ConfiguredComplexInputs" Type="' + CONFIGURED_INPUT_ARRAY_TYPE + '"';
  if (!tap && !toggle) return open + ' />';
  let out = open + '>\n';
  if (tap) {
    out += renderConfiguredInput(
      'Visu_TapInput',
      'Tap',
      'Configure the tapping of a Boolean variable',
      configuredInputMember('1186196937', 'string', tap)
    );
  }
  if (toggle) {
    out += renderConfiguredInput(
      'Visu_ToggleInput',
      'Toggle',
      'Configure the toggling of a Boolean variable',
      configuredInputMember('1186196937', 'string', toggle) +
        configuredInputMember('2164770859', 'bool', spec.toggleOn ?? 'False')
    );
  }
  return out + '              </Array>';
}

interface InputActionCatalog {
  array_type: string;
  [name: string]: any;
}

let inputActionCache: InputActionCatalog | null = null;
function readInputActions(): InputActionCatalog {
  if (!inputActionCache) {
    inputActionCache = JSON.parse(fs.readFileSync(path.join(catalogDir(), 'input_actions.json'), 'utf8')).visual_element_input_actions;
  }
  return inputActionCache!;
}

/** Render VisualElementInputActions (switch screen / ST snippet / toggle / write variable / open dialog). */
function renderInputActions(actions: Array<{ event?: string; type: string; values?: Record<string, unknown> }> | undefined): string {
  if (!actions || actions.length === 0) return '<Dictionary Type="System.Collections.Hashtable" Name="VisualElementInputActions" />';
  const specs = readInputActions();
  const groups = new Map<string, typeof actions>();
  for (const a of actions) {
    const key = a.event ?? 'OnMouseClick';
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(a);
  }
  const lines: string[] = ['<Dictionary Type="System.Collections.Hashtable" Name="VisualElementInputActions">'];
  for (const key of Array.from(groups.keys()).sort()) {
    lines.push('  <Entry>', '    <Key>', `      <Single Type="string">${xmlEscape(key)}</Single>`, '    </Key>', '    <Value>', `      <Array Type="${specs.array_type}">`);
    for (const a of groups.get(key)!) {
      const spec = specs[a.type];
      if (!spec) throw new Error(`Unknown visual element input action: ${a.type}`);
      lines.push(`        <Single Type="${spec.type}" Method="IArchivable">`);
      const vals = a.values ?? {};
      for (const field of spec.fields as Array<Record<string, string>>) {
        const xmlName = field.xml_name;
        const kind = field.kind ?? 'string';
        if (kind === 'null') { lines.push(`          <Null Name="${xmlName}" />`); continue; }
        const fieldName = field.name;
        const rawVal = fieldName && vals[fieldName] !== undefined ? vals[fieldName] : (field.default ?? '');
        const val = typeof rawVal === 'boolean' ? (rawVal ? 'True' : 'False') : String(rawVal);
        if (kind === 'dict') {
          const dict = fieldName && vals[fieldName] && typeof vals[fieldName] === 'object' ? vals[fieldName] as Record<string, unknown> : null;
          if (!dict || Object.keys(dict).length === 0) { lines.push(`          <Dictionary Type="System.Collections.Hashtable" Name="${xmlName}" />`); }
          else {
            lines.push(`          <Dictionary Type="System.Collections.Hashtable" Name="${xmlName}">`);
            for (const [k, v] of Object.entries(dict)) {
              lines.push('            <Entry>', '              <Key>', `                <Single Type="string">${xmlEscape(k)}</Single>`, '              </Key>', '              <Value>', `                <Single Type="string">${xmlEscape(String(v))}</Single>`, '              </Value>', '            </Entry>');
            }
            lines.push('          </Dictionary>');
          }
          continue;
        }
        lines.push(`          <Single Name="${xmlName}" Type="${kind}">${xmlEscape(val)}</Single>`);
      }
      lines.push('        </Single>');
    }
    lines.push('      </Array>', '    </Value>', '  </Entry>');
  }
  lines.push('</Dictionary>');
  return lines.join('\n');
}

/**
 * A captured VisuFbFrame carries a cached interface tree (TypeNodeChildren
 * under VisNodeRefs33) describing the template's original target screen.
 * When frameScreen is overridden to another screen, that cached interface no
 * longer matches and CODESYS compilation fails with
 * "所引用的可视化的界面不匹配当前的配置". Clear the cached interface children
 * (the compiler then resolves the target screen's own interface).
 */
function clearFrameInterfaceChildren(xml: string): string {
  let out = xml;
  let pos = 0;
  const refMarker = '<Single Name="VisNodeRefs33" Type="string">';
  const listMarker = '<List Name="TypeNodeChildren" Type="System.Collections.ArrayList">';
  while (pos < out.length) {
    const ref = out.indexOf(refMarker, pos);
    if (ref < 0) break;
    const listStart = out.indexOf('<List Name="TypeNodeChildren"', ref);
    if (listStart < 0) break;
    const listTagEnd = out.indexOf('>', listStart);
    if (listTagEnd < 0) throw new Error('Malformed Frame XML: unterminated TypeNodeChildren list.');
    if (out[listTagEnd - 1] === '/') {
      pos = listTagEnd + 1;
      continue;
    }
    let depth = 0;
    let scan = listStart;
    let end = -1;
    while (scan < out.length) {
      const open = out.indexOf('<List', scan);
      const close = out.indexOf('</List>', scan);
      if (close < 0) throw new Error('Malformed Frame XML: unbalanced TypeNodeChildren list.');
      if (open >= 0 && open < close) {
        const openEnd = out.indexOf('>', open);
        if (openEnd < 0) throw new Error('Malformed Frame XML: unterminated List tag.');
        if (out[openEnd - 1] !== '/') depth += 1;
        scan = openEnd + 1;
      } else {
        depth -= 1;
        if (depth === 0) {
          end = close + '</List>'.length;
          break;
        }
        scan = close + '</List>'.length;
      }
    }
    if (end < 0) throw new Error('Malformed Frame XML: could not locate TypeNodeChildren end.');
    out = out.slice(0, listStart) + listMarker.replace(/>$/, ' />') + out.slice(end);
    pos = listStart + listMarker.length;
  }
  return out;
}

/** Render VisualElemMemberList entries for VisuFbFrame interface parameters. */
function renderFrameParamMembers(spec: VisuElementSpec, catalog: Catalog): string {
  const defs = Array.isArray(catalog.params) ? catalog.params : [];
  if (!Array.isArray(catalog.params) || defs.length === 0) return '';
  const provided = spec.params ?? {};
  const entries = (catalog.params as FrameCatalogParam[])
    .map((def) => {
      const name = def.name ?? '';
      if (!name || !def.member_id) return '';
      const raw = provided[name] !== undefined ? provided[name] : def.default;
      const text = raw === undefined || raw === null ? '' : String(raw);
      if (text === '') return '';
      return (
        `<Single Type="${MEMBER_TYPE}" Method="IArchivable">\n` +
        `                <Single Name="Id" Type="long">${def.member_id}</Single>\n` +
        `                <Single Name="Value" Type="string">${xmlEscape(text)}</Single>\n` +
        `              </Single>`
      );
    })
    .filter(Boolean);
  return entries.join('\n                ');
}

function elementTemplateValues(
  spec: VisuElementSpec,
  catalog: Catalog,
  geometry: { x: number; y: number; width: number; height: number; centerX: number; centerY: number },
  ids: { identifier: string; identificationGuid: string; owningGuid: string; visualElementId: number }
): Record<string, string> {
  const fillDefault = catalog.themeable_colors?.fill?.default_signed ?? -1;
  const frameDefault = catalog.themeable_colors?.frame?.default_signed ?? -16777216;
  const fill = parseColorUint(spec.fill, fillDefault);
  const frame = parseColorUint(spec.frame, frameDefault);
  const fontColor = parseColorUint(spec.fontColor, -1);
  const fontSigned = toSignedInt32(fontColor);
  const shapeVariants = catalog.shape_variants ?? {};
  const shapeKey = spec.shape ?? catalog.default_shape ?? 'rectangle';
  const shapeCode = shapeVariants[shapeKey] ?? shapeKey;
  const values: Record<string, string> = {
    X: String(geometry.x),
    Y: String(geometry.y),
    WIDTH: String(geometry.width),
    HEIGHT: String(geometry.height),
    CENTER_X: String(geometry.centerX),
    CENTER_Y: String(geometry.centerY),
    IDENTIFIER: xmlEscape(ids.identifier),
    IDENTIFICATION_GUID: ids.identificationGuid,
    OWNING_GUID: ids.owningGuid,
    VISUAL_ELEMENT_ID: String(ids.visualElementId),
    FILL_COLOR_UINT: fill,
    FRAME_COLOR_UINT: frame,
    FONT_COLOR_UINT: fontColor,
    FONT_COLOR_SIGNED: fontSigned,
    FONT_COLOR_STRUCT: fontColorStruct(fontSigned),
    FONT_NAME: xmlEscape(spec.fontName ?? 'Arial'),
    FONT_SIZE: String(spec.fontSize ?? 12),
    H_ALIGN: xmlEscape(spec.hAlign ?? 'HCENTER'),
    V_ALIGN: xmlEscape(spec.vAlign ?? 'VCENTER'),
    TEXT: xmlEscape(spec.text ?? (spec.textVar ? '%s' : '')),
    TEXT_ID: xmlEscape(spec.textId ?? ''),
    TEXT_VAR: xmlEscape(spec.textVar ?? ''),
    TAP_VAR: xmlEscape(spec.tapVar ?? ''),
    VAR: xmlEscape(spec.var ?? ''),
    ITEMS: xmlEscape(spec.items ?? ''),
    STYLE_ROLE: xmlEscape(spec.styleRole ?? 'Element-Lamp-Lamp1-Green'),
    SHAPE: xmlEscape(shapeCode),
    GRADIENT_MEMBERS: '',
    // 按钮/形状模板：写完整 ConfiguredComplexInputs（tap/toggle 运行时真正生效的位置）
    CONFIGURED_COMPLEX_INPUTS: renderConfiguredInputs(spec),
    VISUAL_ELEMENT_INPUT_ACTIONS: renderInputActions(spec.inputActions),
    // line 的端点在 CODESYS 中是页面绝对坐标；这里接受相对于元件 x/y 的偏移并自动换算
    X1: String(geometry.x + Math.trunc(spec.x1 ?? 0)),
    Y1: String(geometry.y + Math.trunc(spec.y1 ?? 0)),
    X2: String(geometry.x + Math.trunc(spec.x2 ?? geometry.width)),
    Y2: String(geometry.y + Math.trunc(spec.y2 ?? 0)),
    SCREEN_NAME: xmlEscape(String(spec.frameScreen ?? catalog.screen ?? '').trim()),
    PARAM_MEMBERS: renderFrameParamMembers(spec, catalog),
  };
  // catalog.template_params（如 image-switcher 的 IMAGE_OFF/IMAGE_ON/VAR）逐个映射为模板占位符
  for (const [placeholder, def] of Object.entries(catalog.template_params ?? {})) {
    const paramName = def.param ?? '';
    const raw = paramName ? elementParamValue(spec, paramName) : undefined;
    values[placeholder] = xmlEscape(String(raw ?? def.default ?? ''));
  }
  return values;
}

function elementParamValue(spec: VisuElementSpec, paramName: string): unknown {
  const record = spec as unknown as Record<string, unknown>;
  if (record[paramName] !== undefined && record[paramName] !== null) return record[paramName];
  const aliases: Record<string, string> = {
    corner_radius: 'cornerRadius',
    border_width: 'borderWidth',
    alarm_fill: 'alarmFill',
    alarm_frame: 'alarmFrame',
    alarm_text: 'fontColor',
    color_var: 'colorVar',
    font_name: 'fontName',
    font_size: 'fontSize',
    h_align: 'hAlign',
    v_align: 'vAlign',
    text_id: 'textId',
    text_var: 'textVar',
    line_end_style: 'lineEndStyle',
    image_off: 'imageOff',
    image_on: 'imageOn',
  };
  const alias = aliases[paramName];
  return alias ? record[alias] : undefined;
}

function renderElement(
  spec: VisuElementSpec,
  xmlSoFar: string,
  index: number,
  ownerGuid: string,
  nextId: number,
  frameTemplateDir?: string
): { fragment: string; identifier: string } {
  const frameSource = spec.type === 'frame' ? readFrameCatalog(spec.frameTemplate, frameTemplateDir) : null;
  const catalog = frameSource ? frameSource.catalog : readCatalog(spec.type);
  let template = frameSource ? readTemplateFile(frameSource.templatePath) : readTemplate(catalog.golden_template);
  if (spec.type === 'frame') {
    const targetScreen = String(spec.frameScreen ?? catalog.screen ?? '').trim();
    const templateScreen = String(catalog.screen ?? '').trim();
    if (!targetScreen) {
      throw new Error(`Element[${index}] frame has no target screen; set frameScreen or catalog.screen.`);
    }
    if (templateScreen && targetScreen !== templateScreen) {
      const supplied = Object.entries(spec.params ?? {}).filter(
        ([, value]) => value !== undefined && value !== null && String(value) !== ''
      );
      // No interface values supplied: embed the target page with no parameters
      // and drop the template's cached interface (which may not exist on the
      // target page). With params supplied, keep the template interface tree so
      // users can target a page implementing the same interface.
      if (supplied.length === 0) {
        template = clearFrameInterfaceChildren(template);
      }
    }
  }
  const x = Math.trunc(spec.x);
  const y = Math.trunc(spec.y);
  const width = Math.trunc(spec.width);
  const height = Math.trunc(spec.height);
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(width) || !Number.isFinite(height)) {
    throw new Error(`Element[${index}] has invalid geometry.`);
  }
  if (x < 0 || y < 0 || width <= 0 || height <= 0) {
    throw new Error(`Element[${index}] bounds invalid: x=${x}, y=${y}, width=${width}, height=${height}`);
  }
  const sizeX = readIntMember(xmlSoFar, 'SizeX');
  const sizeY = readIntMember(xmlSoFar, 'SizeY');
  if (sizeX > 0 && (x + width > sizeX || y + height > sizeY)) {
    throw new Error(
      `Element[${index}] bounds ${x},${y} ${width}x${height} outside screen ${sizeX}x${sizeY}`
    );
  }
  const identifier = `GenElemInst_${nextId}`;
  const identificationGuid = `${nextId.toString(16).padStart(8, '0')}-0000-4000-8000-000000000000`;
  const geometry = {
    x,
    y,
    width,
    height,
    centerX: x + Math.floor(width / 2),
    centerY: y + Math.floor(height / 2),
  };
  const values = elementTemplateValues(spec, catalog, geometry, {
    identifier,
    identificationGuid,
    owningGuid: ownerGuid,
    visualElementId: index,
  });

  let fragment = replacePlaceholders(template, values);
  // 点动按钮只保留 Tap variable（1647042231）；模板里 Toggle variable（1999528970）也会写入 tapVar，必须清空避免自锁。
  if (spec.type === 'button' && spec.tapVar) {
    fragment = setMemberValue(fragment, '1999528970', '');
  }
  // Toggle color 变量是成员 1999528970（m_pColorVariables..ToggleColor）；不能写 2478807622（那是 m_BitmapInfo.m_stStaticID 图像 ID，会报“配置形象不存在”）。
  if (spec.type === 'button' && spec.toggleVar) {
    fragment = setMemberValue(fragment, '1999528970', spec.toggleColorVar ?? '<toggle/tap variable>');
  }
  // label templates embed an empty self-closed VisualElementInputActions dictionary; fill it when actions are present.
  if (spec.inputActions && spec.inputActions.length > 0) {
    const renderedActions = renderInputActions(spec.inputActions);
    const emptyActions = '<Dictionary Type="System.Collections.Hashtable" Name="VisualElementInputActions" />';
    if (fragment.includes(emptyActions)) {
      fragment = fragment.replace(emptyActions, renderedActions);
    } else {
      fragment = fragment.replace(
        /<Dictionary\s+Type="System\.Collections\.Hashtable"\s+Name="VisualElementInputActions"\s*\/>/,
        renderedActions
      );
    }
  }
  // Native templates collected from MetaFacture keep an empty self-closed ConfiguredComplexInputs array.
  // Fill it for button-like controls (switch family / button) when tapVar or toggleVar is provided.
  if (spec.tapVar || spec.toggleVar) {
    const emptyInputs = /<Array\s+Name="ConfiguredComplexInputs"\s+Type="\{1de566f6-72a7-494c-9353-9a418172c96e\}"\s*\/>/;
    if (emptyInputs.test(fragment)) {
      fragment = fragment.replace(emptyInputs, renderConfiguredInputs(spec));
    }
  }
  // 显式颜色一律写成标量 uint 并断开 NamedColor 样式角色，避免 Flat 样式把按钮/文本覆盖成默认灰色或黑色。
  if (spec.fill !== undefined) {
    fragment = replaceColorMember(fragment, '2812299069', parseColorUint(spec.fill, catalog.themeable_colors?.fill?.default_signed ?? -1));
  }
  if (spec.frame !== undefined) {
    const frameUint = parseColorUint(spec.frame, catalog.themeable_colors?.frame?.default_signed ?? -16777216);
    fragment = replaceColorMember(fragment, '494569607', frameUint);
    // line 的 2341735680 是样式边框色；button 的同名成员是 Element-Control-Color（实际按钮底色），见下方按 fill 覆盖
    if (spec.type === 'line') {
      fragment = replaceColorMember(fragment, '2341735680', frameUint);
    }
  }
  // button 实际底色由 2341735680 (Element-Control-Color) 决定，显式 fill 必须写到这里，否则 Flat 样式会把白底/自定义底色画成主题灰
  if (spec.type === 'button' && spec.fill !== undefined) {
    const fillUint = parseColorUint(spec.fill, catalog.themeable_colors?.fill?.default_signed ?? -1);
    fragment = replaceColorMember(fragment, '2341735680', fillUint);
  }
  if (spec.alarmFill !== undefined) {
    const alarmFillUint = parseColorUint(spec.alarmFill, -12337);
    fragment = replaceColorMember(fragment, '493260384', alarmFillUint);
    if (spec.type === 'button') {
      fragment = replaceColorMember(fragment, '438423234', alarmFillUint);
    }
  }
  if (spec.alarmFrame !== undefined) {
    const alarmFrameUint = parseColorUint(spec.alarmFrame, -65536);
    fragment = replaceColorMember(fragment, '135947015', alarmFrameUint);
    if (spec.type === 'line') {
      fragment = replaceColorMember(fragment, '438423234', alarmFrameUint);
    }
    if (spec.type === 'button') {
      fragment = replaceColorMember(fragment, '135947015', alarmFrameUint);
    }
  }
  if (spec.fontColor !== undefined) {
    const fontSigned = toSignedInt32(parseColorUint(spec.fontColor, -1));
    fragment = unlinkFontColor(fragment, fontSigned);
  }

  // 如果用户提供了可选的下拉项等模板参数，也允许通过 catalog.params 覆盖对应成员值
  if (catalog.params) {
    for (const [paramName, definition] of Object.entries(catalog.params)) {
      if (!definition.member_id) continue;
      if (
        paramName === 'x' || paramName === 'y' || paramName === 'width' || paramName === 'height' ||
        paramName === 'x1' || paramName === 'y1' || paramName === 'x2' || paramName === 'y2' ||
        paramName === 'shape' || paramName === 'gradient' ||
        paramName === 'fill' || paramName === 'frame' || paramName === 'alarm_text' ||
        paramName === 'alarm_fill' || paramName === 'alarm_frame'
      ) continue;
      const value = elementParamValue(spec, paramName);
      if (value === undefined || value === null) continue;
      fragment = setMemberValue(fragment, String(definition.member_id), String(value));
    }
  }

  // Raw member overrides (escape hatch for any collected native control's bindings).
  if (spec.members) {
    for (const [memberId, rawValue] of Object.entries(spec.members)) {
      if (rawValue === undefined || rawValue === null) continue;
      const value = typeof rawValue === 'boolean' ? (rawValue ? 'True' : 'False') : String(rawValue);
      fragment = setMemberValue(fragment, String(memberId), value);
    }
  }

  // 模板中可能残留未使用占位符（例如某些模板没有这些占位符），但若模板里还有未知占位符则显式报错
  const leftover = fragment.match(/@@[A-Z0-9_]+@@/);
  if (leftover) {
    throw new Error(`Template ${catalog.golden_template} has unresolved placeholder ${leftover[0]}`);
  }
  return { fragment, identifier };
}

function resolvePathArray(spec: VisuPageSpec): string[] {
  if (spec.path && spec.path.length > 0) return spec.path;
  return ['Application'];
}

/**
 * 生成 Visualization 的 CODESYS native export 文本（完整 <ExportFile> 外层包装由调用方决定）。
 * 返回的内容与 cds-text-sync 的 screen XML 模板结构一致，是单个结构化视图导出对象。
 */
export function buildVisuExport(spec: VisuPageSpec): VisuExportResult {
  const name = (spec.name ?? '').trim();
  if (!name) throw new Error('Visualization name is required.');
  const width = Math.trunc(spec.width ?? 800);
  const height = Math.trunc(spec.height ?? 600);
  if (width <= 0 || height <= 0) throw new Error('Visualization width/height must be positive.');
  const parentGuid = (spec.parentGuid ?? '').trim();
  if (!parentGuid) throw new Error('parentGuid (Application object GUID) is required.');
  const parentSvNodeGuid = (spec.parentSvNodeGuid ?? parentGuid).trim();
  const visuGuid = (spec.guid ?? crypto.randomUUID()).trim();
  const timestamp = spec.timestamp ?? Date.now() * 10000 + 621355968000000000;

  let xml = readTemplate('screen.xml.tmpl');
  const sizeX = width;
  const sizeY = height;

  // 背景：MetaFacture 原生字段里 BackgroundColor / BgUseColor 是 int（有符号），BgColor 是 bool
  const bgUint = parseColorUint(spec.background, 0xffffff);
  const bgSigned = toSignedInt32(bgUint);
  const bgActive = spec.background ? 'True' : 'False';

  const pathXml = resolvePathArray(spec)
    .map((part) => `        <Single Type="string">${xmlEscape(part)}</Single>\n`)
    .join('');

  xml = replacePlaceholders(xml, {
    VISU_GUID: visuGuid,
    PARENT_GUID: parentGuid,
    PARENT_SVNODE_GUID: parentSvNodeGuid,
    NAME: xmlEscape(name),
    SIZE_X: String(sizeX),
    SIZE_Y: String(sizeY),
    UNIQUE_ID_GENERATOR: spec.elements?.length ? String(1 + spec.elements.length) : '1',
    LAST_USED_ID: spec.elements?.length ? String(1 + spec.elements.length) : '1',
    ELEMENTS: '',
    PATH: pathXml,
    BG_ACTIVE: bgActive,
    BG_COLOR: bgSigned,
    BG_COLOR_FALLBACK: bgSigned,
  });
  // 导出根对象必须是 IsRoot=True（原生导出文件如此）
  xml = xml.replace(
    /<Single Name="IsRoot" Type="bool">False<\/Single>/,
    '<Single Name="IsRoot" Type="bool">True</Single>'
  );
  // 模板中的 MetaObject Timestamp 固定占位符：把固定值替换为当前时间
  xml = xml.replace(
    /<Single Name="Timestamp" Type="long">\d+<\/Single>/,
    `<Single Name="Timestamp" Type="long">${timestamp}</Single>`
  );

  // 逐层替换页面尺寸/ID 计数：先在 xml 里写进 SizeX/SizeY 已在占位符中完成
  const elements = spec.elements ?? [];
  const identifiers: string[] = [];
  if (elements.length > 0) {
    xml = openEmptyList(xml, 'VisualElementList');
    const marker = xml.indexOf(VISU_ELEMENT_LIST_START);
    if (marker < 0) throw new Error('Screen template has no VisualElementList');
    let nextId = 2;
    let insertPos = closingList(xml, marker + VISU_ELEMENT_LIST_START.length);
    for (let i = 0; i < elements.length; i++) {
      const rendered = renderElement(elements[i], xml, i, visuGuid, nextId, spec.frameTemplateDir);
      identifiers.push(rendered.identifier);
      xml = xml.slice(0, insertPos) + rendered.fragment + xml.slice(insertPos);
      insertPos += rendered.fragment.length;
      nextId += 1;
    }
    xml = replaceMember(xml, 'LastUsedIdForIdentifier', String(nextId - 1), 'int');
    xml = replaceMember(xml, 'UniqueIdGenerator', String(nextId - 1), 'string');
  }

  // 最终包装成 .export：ExportFile + StructuredView + 导出对象
  const exportXml =
    `<ExportFile>\n` +
    `  <StructuredView Guid="{d9b2b2cc-ea99-4c3b-aa42-1e5c49e65b84}">\n` +
    `<Single xml:space="preserve" Type="{3daac5e4-660e-42e4-9cea-3711b98bfb63}" Method="IArchivable">\n` +
    `  <Null Name="Profile" />\n` +
    `  <List2 Name="EntryList">\n` +
    xml.replace(/^<\?xml[^>]*\?>\s*/, '') +
    `\n  </List2>\n` +
    `</Single>\n` +
    `  </StructuredView>\n` +
    `</ExportFile>\n`;

  return { xml: exportXml, guid: visuGuid, elementIdentifiers: identifiers };
}