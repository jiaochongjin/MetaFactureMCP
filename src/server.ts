/**
 * MetaFacture MCP Server。
 *
 * 工具通过文件 IPC 驱动一个常驻（可见 UI）的 MetaFacture 实例；也支持 headless 模式
 * （每条命令启动一次 --noUI 的 MetaFacture，需要管理员权限）。
 * 参考架构：Codesys-MCP-Master（MIT，phobicdotno），针对 MetaFacture（CODESYS V3.5 SP18 内核，
 * 中科时代 SINSEGYE Automation）重写了安装探测、启动器、attach 脚本与工具层。
 */

import * as path from 'path';
import * as fs from 'fs';
import { execFileSync } from 'child_process';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { ServerConfig, IpcResult, ScriptExecutor } from './types';
import {
  MetaFactureLauncher,
  DecisionNeededError,
  ElevationRequiredError,
  UnsavedChoice,
  findRunningMetaFacture,
  isProcessElevated,
} from './launcher';
import { writeAttachScript, defaultAttachScriptPath } from './attach';
import {
  installAttachCommand,
  getAttachCommandStatus,
  defaultScriptCommandsDir,
  ATTACH_BUTTON_NAME,
  AttachCommandInstallResult,
} from './attach-command';
import { HeadlessExecutor } from './headless';
import {
  ScriptManager,
  pyLiteral,
  pyRaw,
  pyTriple,
  rememberDeviceCredentials,
  rememberedDeviceUser,
  rememberedDevicePassword,
} from './script-manager';
import { serverLog, setLogLevel } from './logger';
import { ST_STYLE_GUIDE, USER_GUIDE } from './st-style';
import { APPLE_DESIGN_GUIDE } from './apple-design';
import { PITFALLS_GUIDE } from './pitfalls';
import { getVersionBanner, getVersionInfoText, getChangelogMarkdown } from './version';
import { registerUpstreamTools } from './upstream-tools';
import { registerVisuTools } from './visu-tools';
import { registerToolkitExtraTools } from './toolkit-extra-tools';
import {
  getProjectEntry,
  markPagesVerified,
  readSyncManifest,
  RegressionCase,
  selectRegressionCases,
  SyncManifest,
  writeSyncManifest,
} from './visu/sync';

type ToolResponse = { content: Array<{ type: 'text'; text: string }>; isError: boolean };

// ─────────────────────────────────────────────────────────────────────────────
// 通用小工具
// ─────────────────────────────────────────────────────────────────────────────

function textResponse(text: string, isError = false): ToolResponse {
  return { content: [{ type: 'text' as const, text }], isError };
}

function pyBool(v: boolean): string {
  return v ? 'True' : 'False';
}

function pyOptBool(v: boolean | undefined): string {
  return v === undefined ? 'None' : pyBool(v);
}

function pyOptStr(v: string | undefined): string {
  return v === undefined ? 'None' : pyLiteral(v);
}

/** Python 列表字面量（每个元素为字符串）。 */
function pyStrList(items: string[]): string {
  return '[' + items.map(pyLiteral).join(', ') + ']';
}

/** Python [(expression, value), ...] 字面量。 */
function pyAssignments(items: Array<{ expression: string; value: string }>): string {
  return '[' + items.map((a) => `(${pyLiteral(a.expression)}, ${pyLiteral(a.value)})`).join(', ') + ']';
}

/** 把用户输入路径解析为绝对路径。 */
function resolvePath(filePath: string, workspaceDir: string): string {
  const cleaned = filePath.trim().replace(/^"+|"+$/g, '');
  return path.normalize(path.isAbsolute(cleaned) ? cleaned : path.join(workspaceDir, cleaned));
}

/** 规范化 POU 路径（统一正斜杠、去掉首尾斜杠）。 */
function sanitizePouPath(pouPath: string): string {
  return pouPath.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
}

/** 放入 Python 双引号字符串的占位符（r"..." 或 "..." 都安全：Windows 路径不含双引号）。 */
function pyPathValue(absPath: string): string {
  return pyRaw(absPath);
}

/** 去掉输出里的 DEBUG 行，保留其他内容。 */
function stripDebug(output: string): string {
  return output
    .split(/\r?\n/)
    .filter((line) => !/^\s*DEBUG:/.test(line))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** 成功则返回 okMessage；失败则返回格式化后的完整输出（含错误）。 */
function handleResult(res: IpcResult, okMessage: string, includeOutputOnSuccess = false): ToolResponse {
  const success = res.success && res.output.includes('SCRIPT_SUCCESS');
  if (success) {
    if (!includeOutputOnSuccess) return textResponse(okMessage);
    const cleaned = stripDebug(res.output);
    return textResponse(`${okMessage}\n${cleaned}`);
  }
  const parts = [res.output?.trim() ?? ''];
  if (res.error && !res.output?.includes(res.error)) parts.push(`Error: ${res.error}`);
  return textResponse(`Operation failed.\n${parts.filter(Boolean).join('\n')}`.trim(), true);
}

/** 用于读取/查询类工具：成功返回去除 DEBUG 的输出；失败返回完整输出 + isError。 */
function handleRawResult(res: IpcResult): ToolResponse {
  const success = res.success && res.output.includes('SCRIPT_SUCCESS');
  if (success) {
    const cleaned = stripDebug(res.output);
    return textResponse(cleaned || '(no output)');
  }
  const parts = [res.output?.trim() ?? ''];
  if (res.error && !res.output?.includes(res.error)) parts.push(`Error: ${res.error}`);
  return textResponse(`Operation failed.\n${parts.filter(Boolean).join('\n')}`.trim(), true);
}

/** 清理编译消息 JSON 并格式化输出为文本。 */
interface CompileMessage {
  severity: string;
  text: string;
  object?: string;
  line?: number;
}

function extractCompileMessages(output: string): CompileMessage[] {
  const startMarker = '### COMPILE_MESSAGES_START ###';
  const endMarker = '### COMPILE_MESSAGES_END ###';
  const s = output.indexOf(startMarker);
  const e = output.indexOf(endMarker);
  if (s === -1 || e === -1 || s >= e) return [];
  try {
    return JSON.parse(output.substring(s + startMarker.length, e).trim()) as CompileMessage[];
  } catch {
    return [];
  }
}

function formatCompileMessages(messages: CompileMessage[]): string {
  return messages
    .map((m) => {
      const loc = m.object ? (m.line != null ? ` [${m.object}:${m.line}]` : ` [${m.object}]`) : '';
      return `${m.severity.toUpperCase()}: ${m.text}${loc}`;
    })
    .join('\n');
}

// ─────────────────────────────────────────────────────────────────────────────
// IEC 保留字检查（与参考项目一致的思路：在写入工程前拒绝明显的非法变量名）
// ─────────────────────────────────────────────────────────────────────────────

const RESERVED_IEC_KEYWORDS = new Set([
  'IF', 'THEN', 'ELSIF', 'ELSE', 'END_IF', 'CASE', 'OF', 'END_CASE', 'FOR', 'TO', 'BY', 'DO', 'END_FOR',
  'WHILE', 'END_WHILE', 'REPEAT', 'UNTIL', 'END_REPEAT', 'EXIT', 'CONTINUE', 'RETURN',
  'VAR', 'VAR_INPUT', 'VAR_OUTPUT', 'VAR_IN_OUT', 'VAR_TEMP', 'VAR_STAT', 'VAR_EXTERNAL', 'VAR_ACCESS',
  'VAR_CONFIG', 'END_VAR', 'CONSTANT', 'RETAIN', 'PERSISTENT', 'AT', 'READ_ONLY', 'READ_WRITE',
  'BOOL', 'BIT', 'BYTE', 'WORD', 'DWORD', 'LWORD', 'SINT', 'INT', 'DINT', 'LINT', 'USINT', 'UINT', 'UDINT', 'ULINT',
  'REAL', 'LREAL', 'STRING', 'WSTRING', 'TIME', 'LTIME', 'DATE', 'LDATE', 'TIME_OF_DAY', 'TOD', 'DATE_AND_TIME', 'DT',
  'ARRAY', 'POINTER', 'REFERENCE', 'ANY', 'ANY_BIT', 'ANY_DATE', 'ANY_INT', 'ANY_NUM', 'ANY_REAL', 'ANY_STRING',
  'TRUE', 'FALSE', 'EXTENDS', 'IMPLEMENTS', 'THIS', 'SUPER', 'ABSTRACT', 'PUBLIC', 'PRIVATE', 'PROTECTED', 'INTERNAL',
  'PROGRAM', 'FUNCTION_BLOCK', 'FUNCTION', 'END_PROGRAM', 'END_FUNCTION_BLOCK', 'END_FUNCTION', 'METHOD', 'END_METHOD',
  'PROPERTY', 'END_PROPERTY', 'TYPE', 'END_TYPE', 'STRUCT', 'END_STRUCT', 'UNION', 'END_UNION', 'INTERFACE', 'END_INTERFACE',
  'ACTION', 'END_ACTION', 'AND', 'OR', 'XOR', 'NOT', 'MOD', 'AND_THEN', 'OR_ELSE',
  'ADR', 'SIZEOF', 'BITADR', '__NEW', '__DELETE', '__TRY', '__CATCH', '__FINALLY', '__ENDTRY',
  'LD', 'LDN', 'ST', 'STN', 'S', 'R', 'ANDN', 'ORN', 'XORN', 'CAL', 'CALC', 'CALCN', 'RET', 'RETC', 'RETCN', 'JMPC', 'JMPCN',
  'PARAMS', 'INI', 'FINAL', 'FROM', 'VAR_INST', 'VAR_GENERIC', 'LTOD', 'LDT',
]);

const COMPILER_OPERATOR_KEYWORDS = new Set([
  'ADD', 'SUB', 'MUL', 'DIV', 'MOVE', 'INDEXOF', 'SIN', 'COS', 'TAN', 'ASIN', 'ACOS', 'ATAN',
  'EXP', 'EXPT', 'LN', 'LOG', 'SQRT', 'ABS', 'TRUNC', 'SHL', 'SHR', 'ROL', 'ROR',
  'SEL', 'MAX', 'MIN', 'LIMIT', 'MUX', 'GT', 'GE', 'EQ', 'NE', 'LE', 'LT',
]);

/** 时间字面量后缀 / S、R 单字母名：仅作为变量名时拒绝。 */
const TIME_SUFFIX_NAMES = new Set(['s', 't', 'd', 'm', 'h', 'ms', 'us', 'ns', 'S', 'R']);

function blankNonCode(code: string): string {
  return code.replace(/\(\*[\s\S]*?\*\)|\/\/[^\n]*|\{[^}]*\}|'(?:\$.|[^'$])*'|"(?:\$.|[^"$])*"/g, (m) =>
    m.replace(/[^\n]/g, ' ')
  );
}

/** 枚举声明里的成员名（TYPE E : (a, b := 2); END_TYPE）。 */
export function enumMemberNames(declarationCode: string): string[] {
  const code = blankNonCode(declarationCode);
  const names: string[] = [];
  const head = /\bTYPE\s+[A-Za-z_][A-Za-z0-9_]*\s*:\s*\(/gi;
  let m: RegExpExecArray | null;
  while ((m = head.exec(code)) !== null) {
    let depth = 1;
    let item = '';
    let i = head.lastIndex;
    for (; i < code.length && depth > 0; i++) {
      const ch = code[i];
      if (ch === '(' || ch === '[') depth++;
      else if (ch === ')' || ch === ']') depth--;
      if (depth === 0 || (depth === 1 && ch === ',')) {
        const name = item.split(':=')[0].trim();
        if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) names.push(name);
        item = '';
      } else {
        item += ch;
      }
    }
    head.lastIndex = i;
  }
  return names;
}

/** 检查 declarationCode 中是否有 IEC 保留字/编译器运算符被用作变量名或枚举成员。 */
export function findReservedIecIdentifiers(declarationCode: string | undefined): string[] {
  if (!declarationCode) return [];
  const warnings: string[] = [];
  const seen = new Set<string>();
  const check = (name: string, what: '变量名' | '枚举成员') => {
    if (!name || seen.has(name)) return;
    const upper = name.toUpperCase();
    if (RESERVED_IEC_KEYWORDS.has(upper)) {
      seen.add(name);
      warnings.push(`'${name}' 是 IEC 61131-3 保留字，不能用作${what}（IEC 标识符不区分大小写）。请改名。`);
    } else if (COMPILER_OPERATOR_KEYWORDS.has(upper)) {
      seen.add(name);
      warnings.push(`'${name}' 与 CODESYS 编译器运算符 '${upper}' 冲突（标识符不区分大小写），不能用作${what}。请改名。`);
    } else if (what === '变量名' && TIME_SUFFIX_NAMES.has(name)) {
      seen.add(name);
      warnings.push(`'${name}' 与时间字面量后缀或 S/R 置位复位语义冲突，请改用更完整的名称。`);
    } else if (name.includes('__')) {
      seen.add(name);
      warnings.push(`'${name}' 含有双下划线 '__'，IEC 编译器保留这种命名，请改名。`);
    }
  };

  const pattern = /^\s*((?:[A-Za-z_][A-Za-z0-9_]*\s*,\s*)*[A-Za-z_][A-Za-z0-9_]*)\s*(?:AT\s+%[\w.]+\s*)?:\s*[A-Za-z_]/gim;
  const code = blankNonCode(declarationCode);
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(code)) !== null) {
    for (const rawName of match[1].split(',')) check(rawName.trim(), '变量名');
  }
  for (const name of enumMemberNames(declarationCode)) check(name, '枚举成员');
  return warnings;
}

// ─────────────────────────────────────────────────────────────────────────────
// 延迟启动的 persistent 执行器
// ─────────────────────────────────────────────────────────────────────────────

class LazyPersistentExecutor implements ScriptExecutor {
  constructor(private launcher: MetaFactureLauncher, private autoLaunch: boolean) {}

  async executeScript(content: string, timeoutMs?: number): Promise<IpcResult> {
    const state = this.launcher.getStatus().state;
    if (state === 'launching') {
      await this.waitForReady(120_000);
    } else if (state !== 'ready') {
      // 优先接管用户手动打开的 MetaFacture 中已经运行的 attach watcher（即使禁用了自动启动）。
      const adopted = await this.launcher.tryAdoptExistingSessions();
      if (!adopted) {
        if (!this.autoLaunch) {
          throw new Error('MetaFacture 尚未启动（--no-auto-launch）。请先调用 launch_metafacture 或 attach_metafacture。');
        }
        await this.launcher.launch();
      }
    }
    return this.launcher.executeScript(content, timeoutMs);
  }

  private async waitForReady(timeoutMs: number): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const st = this.launcher.getStatus();
      if (st.state === 'ready') return;
      if (st.state !== 'launching') {
        throw new Error(
          `MetaFacture 启动未完成：当前状态 '${st.state}'` + (st.lastError ? `（${st.lastError}）` : '')
        );
      }
      await new Promise((r) => setTimeout(r, 500));
    }
    throw new Error('等待并发的 MetaFacture 启动超时。');
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// attach 指引（临时执行脚本 + 一键工具栏命令）
// ─────────────────────────────────────────────────────────────────────────────

function buildAttachGuide(
  scriptPath: string,
  installInfo: AttachCommandInstallResult | null,
  installError: string | null
): string {
  const running = findRunningMetaFacture();
  const runningText =
    running.length > 0
      ? running.map((p) => `  - PID ${p.pid}${p.exePath ? `（${p.exePath}）` : ''}`).join('\n')
      : '  （当前没有检测到运行中的 MetaFacture 进程，请先以管理员身份手动启动它）';

  const lines: string[] = [];
  lines.push('尚未接管到 MetaFacture。已准备两种接管方式：');
  lines.push('');
  if (installInfo) {
    lines.push('【方式 A｜一键工具栏图标（推荐，只需配置一次）】');
    lines.push(`  已写入 MetaFacture Script Commands：${installInfo.configPath}`);
    lines.push(`  命令名："${ATTACH_BUTTON_NAME}"`);
    lines.push('  启用步骤：重启 MetaFacture → 工具(Tools) → 自定义(Customize) → 勾选“脚本引擎命令”类别 → “工具栏”页把该命令加到工具栏。');
    lines.push('  以后每次手动打开 MetaFacture，只要点一次工具栏上的该图标，脚本会立即返回并安装 watcher，MCP 随后会自动接管。');
  } else {
    lines.push(`【方式 A｜一键工具栏图标】安装失败：${installError ?? '未知错误'}（不影响方式 B）`);
  }
  lines.push('');
  lines.push('【方式 B｜立即接管当前已打开的窗口（无需重启）】');
  lines.push('  1) 在已打开的 MetaFacture 中点击：工具(Tools) → 脚本(Scripting) → 执行脚本文件(Execute Script File...)');
  lines.push(`  2) 选择：${scriptPath}`);
  lines.push('  3) 脚本会立即返回，窗口标题末尾出现 " [MCP]" 表示 watcher 已就绪。');
  lines.push('  4) 直接调用任意 MCP 工具即可，MCP 会自动接管该窗口，无需再次调用 attach_metafacture。');
  lines.push('');
  lines.push('当前运行中的 MetaFacture 进程：');
  lines.push(runningText);
  return lines.join('\n');
}

// ─────────────────────────────────────────────────────────────────────────────
// 工具注册
// ─────────────────────────────────────────────────────────────────────────────

const APP_PATH_DESC =
  "仅多设备工程需要：指定要操作的应用，可传完整路径（如 'Master/Plc Logic/Application'）、设备名（如 'Master'）或唯一的应用名。" +
  '执行前会把它设为工程的 active application。单设备工程可省略。可先用 list_applications 查看。';

const PROJECT_PATH_DESC = '工程文件路径（.approj 应用工程 / .mtproj 多设备工程 / .project）。可传绝对路径，或相对于 workspace 目录的相对路径。';

// 与 Documents 下“未命名2.approj”空白应用工程一致：单设备 SINSEGYE x86_64-Linux-SM-CNC。
const DEFAULT_DEVICE_NAME = 'Sinsegye x86_64-Linux-SM-CNC';

export interface ServerRuntime {
  server: McpServer;
  launcher: MetaFactureLauncher | null;
  executor: ScriptExecutor;
}

/** 创建并注册所有工具的 McpServer（未连接 transport）。 */
export function createMcpServer(config: ServerConfig): ServerRuntime {
  setLogLevel(config.debug ? 'debug' : config.verbose ? 'info' : 'warn');
  const scriptManager = new ScriptManager();
  const workspaceDir = config.workspaceDir;

  let launcher: MetaFactureLauncher | null = null;
  let executor: ScriptExecutor;

  if (config.mode === 'headless') {
    executor = new HeadlessExecutor({
      exePath: config.exePath,
      profileName: config.profileName,
      workspaceDir,
      timeoutMs: config.timeoutMs,
    });
  } else {
    launcher = new MetaFactureLauncher({
      exePath: config.exePath,
      profileName: config.profileName,
      workspaceDir,
      timeoutMs: config.timeoutMs,
    });
    launcher.onStateChange((state) => serverLog.debug(`launcher 状态变化: ${state}`));
    executor = new LazyPersistentExecutor(launcher, config.autoLaunch);
  }

  const server = new McpServer(
    { name: 'metafacture-mcp', version: config.serverVersion },
    {
      capabilities: { tools: {}, resources: {} },
      instructions:
        `MetaFacture MCP（${getVersionBanner()}）：通过 MetaFacture（中科时代，CODESYS V3.5 SP18 内核）的 ScriptEngine 操作 PLC 工程。` +
        `当前安装：${config.installDir}（profile: ${config.profileName}，${config.metafactureVersion} / CODESYS ${config.codesysVersion}）。` +
        `版本与更新记录可用 get_version_info 或资源 metafacture://version 查看；写 ST 代码前建议先读取资源 metafacture://st-style-guide；使用流程见 metafacture://user-guide。`,
    } as any
  );

  // 说明：MCP SDK 的 tool() 泛型在嵌套 Zod shape 上容易触发 TS2589，这里统一走 any 代理。
  const rawTool = (server as any).tool.bind(server);

  const toolHandlers = new Map<string, (args: any) => Promise<ToolResponse>>();
  const addTool = (
    name: string,
    description: string,
    shape: Record<string, z.ZodTypeAny>,
    handler: (args: any) => Promise<ToolResponse>
  ): void => {
    toolHandlers.set(name, handler);
    rawTool(name, description, shape, async (args: any) => {
      try {
        return await handler(args ?? {});
      } catch (err) {
        if (err instanceof DecisionNeededError) {
          return textResponse(err.message, true);
        }
        if (err instanceof ElevationRequiredError) {
          return textResponse(err.message, true);
        }
        const message = err instanceof Error ? err.message : String(err);
        serverLog.error(`工具 ${name} 执行异常: ${message}`);
        return textResponse(message, true);
      }
    });
  };

  const projectShape = (extra: Record<string, z.ZodTypeAny> = {}, withApp = false): Record<string, z.ZodTypeAny> => ({
    projectFilePath: z.string().describe(PROJECT_PATH_DESC),
    ...(withApp ? { applicationPath: z.string().optional().describe(APP_PATH_DESC) } : {}),
    ...extra,
  });

  const runProjectScript = async (
    scriptName: string,
    args: { projectFilePath: string; applicationPath?: string },
    extraParams: Record<string, string>,
    helpers: string[],
    timeoutMs?: number
  ): Promise<IpcResult> => {
    const abs = resolvePath(args.projectFilePath, workspaceDir);
    const script = scriptManager.prepareScriptWithHelpers(
      scriptName,
      {
        PROJECT_FILE_PATH: pyPathValue(abs),
        APPLICATION_PATH: pyLiteral((args.applicationPath ?? '').trim()),
        ...extraParams,
      },
      helpers
    );
    return executor.executeScript(script, timeoutMs);
  };

  const ONLINE_HELPERS = [
    'ensure_project_open',
    'select_application',
    'find_object_by_path',
    'ensure_online_connection',
  ];

  // 从上游 Codesys-MCP-Master 移植的 75 个工具（生成自 src/upstream-tools.ts）。
  registerUpstreamTools({
    addTool,
    scriptManager,
    executor,
    workspaceDir,
    config: { profileName: config.profileName },
  });

  // Visu 可视化原生 XML 生成工具（基础元件 + 复杂元件，离线生成 .export 后交给 import_native）。
  registerVisuTools({
    addTool,
    workspaceDir,
    runProjectScript,
  });

  // @codesys/mcp-toolkit 对齐工具：create_graphical / batch / search_code / checkpoint / trace / sim_test 等。
  registerToolkitExtraTools({
    addTool,
    scriptManager,
    executor,
    workspaceDir,
    runProjectScript,
  });

  addTool(
    'batch',
    '批量顺序执行多个 MCP 工具调用，避免多次往返；每步 {tool, args, waitMs?}。对应 @codesys/mcp-toolkit 的 batch。',
    {
      steps: z
        .array(
          z.object({
            tool: z.string().describe('要调用的工具名。'),
            args: z.record(z.any()).optional().describe('该工具的参数对象。'),
            waitMs: z.number().int().min(0).max(60000).optional().describe('执行后额外等待毫秒数。'),
          })
        )
        .min(1)
        .describe('顺序执行的步骤列表。'),
      continueOnError: z.boolean().optional().describe('某步失败或抛异常时是否继续后续步骤，默认 true。'),
      maxOutputPerStep: z.number().int().min(200).max(20000).optional().describe('每步输出截断长度，默认 4000。'),
      parallel: z.boolean().optional().describe('多线程/并发执行：true 时用并发池同时执行各步骤（默认 false）。写同一工程对象时请自行保证步骤互不冲突；涉及 MetaFacture 脚本的命令仍由 IPC 互斥锁按顺序落入 IDE。'),
      maxConcurrency: z.number().int().min(1).max(16).optional().describe('parallel=true 时的最大并发数，默认 4，最大 16。'),
    },
    async (args: { steps: Array<{ tool: string; args?: Record<string, any>; waitMs?: number }>; continueOnError?: boolean; maxOutputPerStep?: number; parallel?: boolean; maxConcurrency?: number }) => {
      const continueOnError = args.continueOnError !== false;
      const maxLen = args.maxOutputPerStep ?? 4000;
      const lines: string[] = [`批量执行 ${args.steps.length} 步${args.parallel ? `（并发 ${Math.min(args.maxConcurrency ?? 4, 16)} 线程）` : ''}：`];
      let failed = 0;
      const runStep = async (i: number): Promise<{ i: number; entry: string; isErr: boolean }> => {
        const step = args.steps[i];
        const handler = toolHandlers.get(step.tool);
        if (!handler) {
          return { i, entry: `\n[${i + 1}/${args.steps.length}] ${step.tool} -> FAILED: 未知工具`, isErr: true };
        }
        if (step.tool === 'batch') {
          return { i, entry: `\n[${i + 1}/${args.steps.length}] batch -> FAILED: 不允许嵌套 batch`, isErr: true };
        }
        try {
          const res: any = await handler(step.args ?? {});
          const text = (res?.content ?? []).map((c: any) => c?.text ?? '').join('\n');
          const truncated = text.length > maxLen ? text.slice(0, maxLen) + `\n...（截断，共 ${text.length} 字符）` : text;
          const isErr = res?.isError === true;
          return { i, entry: `\n[${i + 1}/${args.steps.length}] ${step.tool} -> ${isErr ? 'FAILED' : 'OK'}\n${truncated}`, isErr };
        } catch (err) {
          return { i, entry: `\n[${i + 1}/${args.steps.length}] ${step.tool} -> FAILED: ${err instanceof Error ? err.message : String(err)}`, isErr: true };
        } finally {
          if (step.waitMs && step.waitMs > 0) await new Promise((r) => setTimeout(r, step.waitMs));
        }
      };
      const results: Array<{ i: number; entry: string; isErr: boolean }> = new Array(args.steps.length);
      if (args.parallel) {
        // 并发池：最多 maxConcurrency 个步骤同时在飞，结果按原始步骤顺序汇总。
        const limit = Math.min(Math.max(1, args.maxConcurrency ?? 4), 16);
        let next = 0;
        let stop = false;
        const workers = Array.from({ length: Math.min(limit, args.steps.length) }, async () => {
          while (!stop) {
            const idx = next++;
            if (idx >= args.steps.length) break;
            const r = await runStep(idx);
            results[idx] = r;
            if (r.isErr) {
              failed++;
              if (!continueOnError) stop = true;
            }
          }
        });
        await Promise.all(workers);
      } else {
        for (let i = 0; i < args.steps.length; i++) {
          const r = await runStep(i);
          results[i] = r;
          if (r.isErr) {
            failed++;
            if (!continueOnError) break;
          }
        }
      }
      for (let i = 0; i < args.steps.length; i++) {
        if (results[i]) lines.push(results[i].entry);
      }
      lines.push(`\n批量完成：${args.steps.length} 步，失败 ${failed} 步。`);
      return textResponse(lines.join('\n'), failed > 0);
    }
  );

  addTool(
    'help',
    '列出当前 MCP 服务器提供的全部工具名称与数量（对应 @codesys/mcp-toolkit 的 help）。',
    { filter: z.string().optional().describe('可选：仅列出名称/描述包含该关键词的工具。') },
    async (args: { filter?: string }) => {
      const names = Array.from(toolHandlers.keys()).sort();
      const filtered = args.filter ? names.filter((n) => n.toLowerCase().includes(args.filter!.toLowerCase())) : names;
      return textResponse(`共 ${names.length} 个工具，匹配 ${filtered.length} 个：\n${filtered.join('\n')}`);
    }
  );

  addTool(
    'open_workspace',
    '在系统文件管理器中打开 MCP 工作目录（对应 @codesys/mcp-toolkit 的 open_workspace）。',
    { subPath: z.string().optional().describe('可选：相对 workspace 的子目录。') },
    async (args: { subPath?: string }) => {
      const target = args.subPath ? path.resolve(workspaceDir, args.subPath) : workspaceDir;
      const { spawn } = require('child_process');
      spawn('explorer.exe', [target], { detached: true, stdio: 'ignore' }).unref();
      return textResponse(`已打开目录: ${target}`);
    }
  );

  // @codesys/mcp-toolkit 兼容入口：{"action":"<name>","args":{...}}，覆盖其全部 action 名称（逐个映射到本服务器独立工具）。
  const codesysActionMap: Record<string, string> = {
    'projects.open': 'open_project', 'projects.create': 'create_project', 'projects.save': 'save_project',
    'projects.close': 'close_project', 'projects.status': 'get_metafacture_status',
    get_project_tree: 'get_project_structure', read_objects: 'get_all_pou_code', search_code: 'search_code', get_outline: 'get_outline',
    write_object: 'set_pou_code', create_object: 'create_pou', create_graphical: 'create_graphical', delete_object: 'delete_object', rename_object: 'rename_object',
    compile: 'compile_project',
    find_library: 'list_libraries', list_libraries: 'list_libraries', add_library: 'add_library', pin_library: 'set_library_reference',
    remove_library: 'remove_library', get_library_api: 'list_libraries', get_signature: 'get_signature',
    find_references: 'find_references', rename_symbol: 'rename_symbol',
    list_tasks: 'list_tasks', configure_task: 'configure_task', get_io_list: 'get_io_list', get_devices: 'get_devices',
    find_device: 'find_device_description', add_device: 'add_device', device_parameters: 'list_device_parameters', configure_device: 'set_device_parameter',
    checkpoint: 'checkpoint', get_changes: 'get_changes', revert_object: 'revert_object',
    sim_start: 'set_simulation_mode', sim_stop: 'set_simulation_mode', sim_status: 'get_application_state', sim_control: 'start_stop',
    sim_read: 'read_variables', sim_write: 'write_variables', sim_force: 'force_variables', sim_unforce: 'unforce_variables', sim_test: 'sim_test',
    trace_setup: 'trace_setup', trace_record: 'trace_record',
    breakpoint_set: 'breakpoint_set', breakpoint_on_change: 'breakpoint_on_change', breakpoint_clear: 'breakpoint_clear',
    debug_status: 'debug_status', debug_step: 'debug_step', debug_continue: 'debug_continue', watch: 'debug_watch',
    hmi_save_screen: 'visu_sync_pages', hmi_template: 'hmi_template', hmi_export_codesys: 'visu_sync_pages', hmi_list: 'hmi_list',
    hmi_delete_screen: 'hmi_delete_screen', hmi_translate: 'edit_text_lines',
    alarm_list: 'alarm_list', alarm_status: 'alarm_status', alarm_acknowledge: 'alarm_acknowledge', alarm_history: 'alarm_history', create_alarm_history: 'create_alarm_history',
    project_report: 'project_report', export_sources: 'export_sources', compare_sources: 'compare_projects',
    batch: 'batch', wait: 'wait', help: 'help', open_workspace: 'open_workspace', show_in_codesys: 'get_metafacture_status',
  };
  const codesysUnsupported: Record<string, string> = {
    hmi_screenshot: '请使用 visu_preview_svg（生成 SVG 预览）配合浏览器/桌面截图；ScriptEngine 不开放 IDE 内嵌浏览器截图。',
    open_hmi: '请使用 visu_preview_svg 或 visu_sync_pages，再在 MetaFacture 中打开 Visu。',
    hmi_save_symbol: '符号库保存在原生 Visu 元素的 SVG/图形资源中；请用 create_image_pool / add_external_file / visu_sync_pages。',
    hmi_symbols: '符号库请通过 visu_list_elements / list_elements 与 create_image_pool 管理。',
    hmi_delete_symbol: '请使用 delete_object 或资源管理工具。',
    hmi_pid: 'P&ID 图请以 visu_sync_pages 原生 Visu 页面/图形方式生成；本服务器未内置 A3 P&ID 导出器。',
    create_recipes: '请使用 create_dut + create_gvl + create_pou 生成配方结构与读写逻辑；本服务器未内置独立 recipe 生成器。',
    result: '本服务器工具为同步返回，没有后台任务编号队列。',
  };

  addTool(
    'codesys',
    '兼容 @codesys/mcp-toolkit 的统一入口：{"action":"<name>","args":{...}}。支持其全部 action 名称并分发到本服务器对应工具；实验性/未公开 IDE 服务动作（如 debug_step、hmi_screenshot、hmi_pid 等）会给出替代方案说明。',
    {
      action: z.string().describe('动作名，如 create_graphical / search_code / compile / sim_test / trace_record。'),
      args: z.record(z.any()).optional().describe('动作参数对象（与对应本服务器工具参数一致）。'),
    },
    async (a: { action: string; args?: Record<string, any> }) => {
      const action = a.action;
      let args: Record<string, any> = { ...(a.args ?? {}) };
      if (codesysUnsupported[action]) return textResponse(`${action}: ${codesysUnsupported[action]}`, true);
      if (action === 'help') return toolHandlers.get('help')!(args);
      if (action === 'read_objects' && Array.isArray(args.paths)) {
        const parts: string[] = [];
        let failed = false;
        for (const p of args.paths) {
          const r: any = await toolHandlers.get('get_pou_code')!({ projectFilePath: args.projectFilePath, applicationPath: args.applicationPath, pouPath: p });
          const text = (r?.content ?? []).map((c: any) => c.text || '').join('\n');
          if (r?.isError) failed = true;
          parts.push(`### ${p}\n${text}`);
        }
        return textResponse(parts.join('\n\n'), failed);
      }
      const target = codesysActionMap[action];
      if (!target) {
        return textResponse(`未知 action: ${action}。支持 actions: ${[...Object.keys(codesysActionMap), ...Object.keys(codesysUnsupported)].sort().join(', ')}`, true);
      }
      // 字段名兼容转换
      if (action === 'write_object') {
        if (args.path !== undefined && args.pouPath === undefined) args.pouPath = args.path;
        if (args.declaration !== undefined && args.declarationCode === undefined) args.declarationCode = args.declaration;
        if (args.implementation !== undefined && args.implementationCode === undefined) args.implementationCode = args.implementation;
      } else if (action === 'delete_object') {
        if (args.path !== undefined && args.objectPath === undefined) args.objectPath = args.path;
      } else if (action === 'create_object') {
        const type = String(args.type || args.kind || 'Program');
        if (/dut|struct|enum|union|alias/i.test(type)) {
          if (args.parentPath === undefined) args.parentPath = args.parent || 'Application/PackML/00_Common';
          if (args.declaration !== undefined && args.declarationCode === undefined) args.declarationCode = args.declaration;
          return toolHandlers.get('create_dut')!(args);
        }
        if (/gvl|global/i.test(type)) {
          if (args.parentPath === undefined) args.parentPath = args.parent || 'Application';
          return toolHandlers.get('create_gvl')!(args);
        }
        if (args.parentPath === undefined) args.parentPath = args.parent || 'Application';
        if (args.declaration !== undefined && args.declarationCode === undefined) args.declarationCode = args.declaration;
        if (args.implementation !== undefined && args.implementationCode === undefined) args.implementationCode = args.implementation;
        return toolHandlers.get(target)!(args);
      } else if (action === 'sim_start') {
        args = { ...args, enabled: true };
      } else if (action === 'sim_stop') {
        args = { ...args, enabled: false };
      } else if (action === 'sim_read') {
        if (args.expressions !== undefined && args.variables === undefined) args.variables = args.expressions;
      }
      const handler = toolHandlers.get(target);
      if (!handler) return textResponse(`内部映射错误: ${action} -> ${target} 不存在。`, true);
      return handler(args);
    }
  );

  addTool(
    'visu_unicode_strings',
    '读取或设置工程的“字符串使用 UTF-8 编码 / Unicode 字符串”选项（Visualization Manager → UseUnicodeStrings），并同步增删 Application 编译器的 VISU_USEWSTRING 定义（保留其他编译器定义）。action=get 查询当前状态；action=enable 开启；action=disable 关闭。开启后 Visu 中文文本按 Unicode 编译，可消除中文字符串截断/无法表示警告；设置会写入工程并自动保存。若当前已打开的工程编译仍报 Unicode 设置不一致，关闭并重开工程一次后再编译。',
    {
      projectFilePath: z.string().describe(PROJECT_PATH_DESC),
      action: z.enum(['get', 'enable', 'disable']).describe('get=查询；enable=开启 Unicode 字符串；disable=关闭。默认 get。').default('get'),
    },
    async (args: { projectFilePath: string; action: 'get' | 'enable' | 'disable' }) => {
      const res = await runProjectScript(
        'visu_unicode_strings',
        args,
        { UNICODE_ACTION: pyLiteral(args.action ?? 'get') },
        ['ensure_project_open']
      );
      return handleRawResult(res);
    }
  );

  // 自动化运行时回归：在线连接后一次脚本内执行 start / write / wait / assert / read / stop 步骤。
  const regressionStepSchema = z.object({
    action: z.enum(['start', 'stop', 'write', 'read', 'assert', 'wait']).describe('步骤类型'),
    variable: z.string().optional().describe('变量路径（write/read/assert 必填，如 GVL.gSimulate 或 Application.GVL.x）'),
    value: z.union([z.string(), z.number(), z.boolean()]).optional().describe('write 写入值'),
    expected: z.union([z.string(), z.number(), z.boolean()]).optional().describe('assert 期望值'),
    tolerance: z.number().optional().describe('assert 数值容差（浮点比较时使用）'),
    ms: z.number().int().min(0).optional().describe('wait 毫秒数（默认 200）'),
    description: z.string().optional().describe('步骤说明'),
  });
  const regressionCaseSchema = z.object({
    name: z.string().min(1).describe('用例名称（如 cylinders / axes）'),
    pages: z.array(z.string().min(1)).optional().describe('该用例覆盖的 Visu 页面名；只跑变更页面时按此字段匹配'),
    steps: z.array(regressionStepSchema).min(1).describe('该用例的回归步骤'),
  });

  addTool(
    'visu_runtime_regression',
    '自动化 Visu/PLC 运行时回归：通过一次在线会话顺序执行 start / write / wait / assert / read / stop 步骤。' +
      '支持 steps 平铺步骤，或 cases 按页面分组的用例；onlyChangedPages=true 时读取同步 manifest，只运行覆盖“已导入但尚未验证的变更页面”的用例，成功后把这些页面标记为已验证（verifiedHash），避免每次全量回归。',
    {
      projectFilePath: z.string().describe(PROJECT_PATH_DESC),
      applicationPath: z.string().optional().describe(APP_PATH_DESC),
      steps: z.array(regressionStepSchema).min(1).optional().describe('平铺回归步骤（与 cases 二选一）'),
      cases: z.array(regressionCaseSchema).min(1).optional().describe('按页面分组的回归用例；合并到同一次在线会话执行'),
      onlyChangedPages: z
        .boolean()
        .optional()
        .describe('仅对同步 manifest 中已导入且 verifiedHash 不等于当前 hash 的变更页面运行匹配用例（需同时提供 cases）'),
      manifestPath: z.string().optional().describe('同步缓存 manifest 路径（默认 <workspace>/.metafacture-visu/sync-manifest.json）'),
      markVerified: z.boolean().optional().describe('用例全部步骤通过后标记对应页面 verifiedHash（默认 true）'),
      timeoutMs: z.number().int().positive().optional().describe('脚本超时毫秒（默认 300000）'),
    },
    async (args: {
      projectFilePath: string;
      applicationPath?: string;
      steps?: any[];
      cases?: RegressionCase[];
      onlyChangedPages?: boolean;
      manifestPath?: string;
      markVerified?: boolean;
      timeoutMs?: number;
    }) => {
      const projectAbs = resolvePath(args.projectFilePath, workspaceDir);
      const manifestAbs = args.manifestPath
        ? resolvePath(args.manifestPath, workspaceDir)
        : path.join(workspaceDir, '.metafacture-visu', 'sync-manifest.json');
      let manifest: SyncManifest | null = null;
      let selectionInfo: any = undefined;
      let runCases: RegressionCase[] | null = null;

      if (args.onlyChangedPages) {
        if (!args.cases || args.cases.length === 0) {
          return textResponse('onlyChangedPages=true 需要同时提供 cases 数组（每个用例用 pages 标注覆盖的页面）。', true);
        }
        manifest = readSyncManifest(manifestAbs);
        if (!manifest) {
          return textResponse(`未找到同步 manifest：${manifestAbs}。请先运行 visu_sync_pages(importPages=true) 生成页面与验证状态。`, true);
        }
        const entry = getProjectEntry(manifest, projectAbs);
        const sel = selectRegressionCases(args.cases, entry);
        selectionInfo = sel;
        if (sel.matchedCases.length === 0) {
          return textResponse(
            JSON.stringify(
              {
                ok: true,
                skipped: true,
                reason:
                  sel.changedPages.length === 0
                    ? '没有待验证的变更页面（全部页面已通过回归）'
                    : '变更页面没有匹配的回归用例',
                changedPages: sel.changedPages,
                uncoveredPages: sel.uncoveredPages,
                skippedCases: sel.skippedCases,
                markedVerified: [],
                manifestPath: manifestAbs,
              },
              null,
              2
            )
          );
        }
        runCases = sel.matchedCases;
      } else if (args.cases && args.cases.length > 0) {
        runCases = args.cases;
        manifest = readSyncManifest(manifestAbs);
      } else if (!args.steps || args.steps.length === 0) {
        return textResponse('visu_runtime_regression 需要提供 steps 或 cases。', true);
      }

      let flatSteps: any[] = [];
      const caseRanges: Array<{ name: string; pages: string[]; start: number; end: number }> = [];
      if (runCases) {
        for (const c of runCases) {
          const start = flatSteps.length;
          for (const step of c.steps) {
            const prefix = `[${c.name}]`;
            flatSteps.push({ ...step, description: step.description ? `${prefix} ${step.description}` : prefix });
          }
          caseRanges.push({ name: c.name, pages: c.pages ?? [], start, end: flatSteps.length });
        }
      } else {
        flatSteps = args.steps ?? [];
      }

      const res = await runProjectScript(
        'visu_runtime_regression',
        args,
        { STEPS_JSON: pyLiteral(JSON.stringify(flatSteps)) },
        ONLINE_HELPERS,
        args.timeoutMs ?? 300000
      );
      const out = res.output || '';
      const summaryMatch = out.match(/###REGRESSION_SUMMARY###\s*([\s\S]*?)\s*###REGRESSION_SUMMARY_END###/);
      let summary: any = null;
      if (summaryMatch) {
        try {
          summary = JSON.parse(summaryMatch[1]);
        } catch {
          summary = null;
        }
      }
      const success = res.success && out.includes('SCRIPT_SUCCESS');

      let caseSummaries: any[] | undefined = undefined;
      let markedVerified: string[] = [];
      if (summary && caseRanges.length > 0) {
        caseSummaries = caseRanges.map((r) => {
          const steps = (summary.steps || []).slice(r.start, r.end);
          const passedCount = steps.filter((s: any) => s.passed).length;
          return {
            name: r.name,
            pages: r.pages,
            passed: passedCount === steps.length,
            total: steps.length,
            passedCount,
          };
        });
        if (manifest && args.markVerified !== false) {
          const entry = getProjectEntry(manifest, projectAbs);
          for (const cs of caseSummaries) {
            if (success && cs.passed && cs.pages.length > 0) {
              markedVerified.push(...markPagesVerified(entry, cs.pages, cs.name));
            }
          }
          markedVerified = Array.from(new Set(markedVerified));
          if (markedVerified.length > 0) writeSyncManifest(manifestAbs, manifest);
        }
      }

      if (summary) {
        const lines = summary.steps.map((s: any) =>
          `${s.passed ? 'PASS' : 'FAIL'} [${s.action}] ${s.description || s.variable || ''}${s.variable ? ` (${s.variable})` : ''}` +
          `${s.expected !== undefined ? ` expected=${s.expected} actual=${s.actual}` : ''}${s.detail ? ` - ${s.detail}` : ''}`
        );
        const payload: any = {
          ok: success,
          total: summary.total,
          passed: summary.passed,
          failed: summary.failed,
          steps: summary.steps,
        };
        if (caseSummaries) {
          payload.cases = caseSummaries;
          payload.manifestPath = manifestAbs;
          if (selectionInfo) {
            payload.changedPages = selectionInfo.changedPages;
            payload.uncoveredPages = selectionInfo.uncoveredPages;
            payload.skippedCases = selectionInfo.skippedCases;
          }
          payload.markedVerified = markedVerified;
        }
        return textResponse(JSON.stringify(payload, null, 2) + '\n\n' + lines.join('\n'), !success);
      }
      const cleaned = stripDebug(out);
      return textResponse(success ? cleaned || '回归通过' : `回归执行失败：\n${cleaned || res.error || ''}`, !success);
    }
  );

  const runPowerShell = (psScript: string): string => {
    const encoded = Buffer.from(psScript, 'utf16le').toString('base64');
    return execFileSync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
      { encoding: 'utf8', timeout: 60000, windowsHide: true }
    ).trim();
  };

  addTool(
    'desktop_screenshot',
    '截取当前主屏幕到 PNG 文件（用于回归测试留证/视觉核对；把目标 Visu 在线仿真窗口置前后调用）。返回图片绝对路径与尺寸。',
    {
      outputPath: z.string().min(1).describe('PNG 输出路径（绝对路径或相对 workspace）'),
    },
    async (args: { outputPath: string }) => {
      const outPath = resolvePath(args.outputPath, workspaceDir);
      fs.mkdirSync(path.dirname(outPath), { recursive: true });
      const escaped = outPath.replace(/'/g, "''");
      const script = `
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
$bmp = New-Object System.Drawing.Bitmap $b.Width, $b.Height
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.CopyFromScreen($b.Location, [System.Drawing.Point]::Empty, $b.Size)
$bmp.Save('${escaped}', [System.Drawing.Imaging.ImageFormat]::Png)
Write-Output ("{0}x{1}" -f $b.Width, $b.Height)
$g.Dispose(); $bmp.Dispose()
`;
      const size = runPowerShell(script);
      return textResponse(JSON.stringify({ ok: true, screenshotPath: outPath, size }, null, 2));
    }
  );

  addTool(
    'desktop_click',
    '在主屏幕坐标 (x,y) 执行鼠标左键单击/双击（Windows 桌面自动化，用于点击 Visu 运行窗口里的按钮做联动回归）。通常先 desktop_screenshot 确认坐标，点击后用 visu_runtime_regression 断言 PLC 变量变化。',
    {
      x: z.number().int().min(0).describe('屏幕 X 坐标（主屏幕像素）'),
      y: z.number().int().min(0).describe('屏幕 Y 坐标（主屏幕像素）'),
      doubleClick: z.boolean().optional().describe('是否双击（默认 false）'),
    },
    async (args: { x: number; y: number; doubleClick?: boolean }) => {
      const x = Math.trunc(args.x);
      const y = Math.trunc(args.y);
      const script = `
Add-Type -AssemblyName System.Windows.Forms
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class NativeMouse {
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int X, int Y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint dwFlags, uint dx, uint dy, uint dwData, UIntPtr dwExtraInfo);
}
"@
[NativeMouse]::SetCursorPos(${x}, ${y}) | Out-Null
Start-Sleep -Milliseconds 80
[NativeMouse]::mouse_event(2, 0, 0, 0, [UIntPtr]::Zero)
[NativeMouse]::mouse_event(4, 0, 0, 0, [UIntPtr]::Zero)
${args.doubleClick ? 'Start-Sleep -Milliseconds 90\n[NativeMouse]::mouse_event(2, 0, 0, 0, [UIntPtr]::Zero)\n[NativeMouse]::mouse_event(4, 0, 0, 0, [UIntPtr]::Zero)' : ''}
Write-Output "clicked ${x},${y}${args.doubleClick ? ' (double)' : ''}"
`;
      const detail = runPowerShell(script);
      return textResponse(JSON.stringify({ ok: true, x, y, doubleClick: !!args.doubleClick, detail }, null, 2));
    }
  );

  // ═══════════════════════════════════════════════════════════════════════════
  //  1) 进程与会话管理
  // ═══════════════════════════════════════════════════════════════════════════

  addTool(
    'get_metafacture_status',
    '返回 MetaFacture MCP 的当前状态：会话状态、PID、模式、安装信息（安装目录 / profile / MetaFacture 版本 / CODESYS 版本）、是否以管理员身份运行、本机运行中的 MetaFacture 进程、attach 脚本路径、一键接管工具栏命令是否已安装等。若检测到手动窗口里已运行的 attach watcher，会自动接管后再返回状态。',
    {},
    async () => {
      // 手动打开的 MetaFacture 中若已执行过 attach 脚本（或点击过工具栏命令），这里直接接管并反映真实状态。
      if (launcher && launcher.getStatus().state !== 'ready') {
        try {
          await launcher.tryAdoptExistingSessions();
        } catch {
          // 探测失败不影响状态返回
        }
      }
      const status = launcher?.getStatus() ?? {
        state: 'stopped',
        pid: null,
        sessionId: null,
        ipcDir: null,
        startedAt: null,
        lastError: null,
        adopted: false,
        attached: false,
      };
      const info = {
        serverVersion: config.serverVersion,
        mode: config.mode,
        state: status.state,
        pid: status.pid,
        sessionId: status.sessionId,
        adopted: status.adopted,
        attached: status.attached,
        startedAt: status.startedAt ? new Date(status.startedAt).toISOString() : null,
        lastError: status.lastError,
        autoLaunch: config.autoLaunch,
        keepAlive: config.keepAlive,
        elevated: isProcessElevated(),
        install: {
          installDir: config.installDir,
          exePath: config.exePath,
          profileName: config.profileName,
          metafactureVersion: config.metafactureVersion,
          codesysVersion: config.codesysVersion,
        },
        workspaceDir: config.workspaceDir,
        runningProcesses: findRunningMetaFacture(),
        attachScriptPath: defaultAttachScriptPath(),
        attachCommand: getAttachCommandStatus(defaultScriptCommandsDir()),
      };
      return textResponse(JSON.stringify(info, null, 2));
    }
  );

  addTool(
    'launch_metafacture',
    '启动（或接管）一个常驻、可见界面的 MetaFacture 实例，并在其中安装 watcher 以供后续所有工具通过文件 IPC 驱动。若手动打开的 MetaFacture 已运行 attach watcher，会直接接管而不再启动新实例。MetaFacture.exe 要求管理员权限：当前 MCP 未提权时会自动通过 Windows UAC 拉起 MetaFacture，在系统弹窗点一次“是”即可；若要把工程关闭并退出程序，调用 shutdown_metafacture。可传 projectPath 让 IDE 通过 --project 原生打开 .mtproj（MetaFacture 的 ScriptEngine.projects.open 无法打开 .mtproj 压缩包，会报中央目录错误）。',
    {
      projectPath: z
        .string()
        .optional()
        .describe('可选：启动时由 MetaFacture 原生打开的工程路径（.mtproj / .project），走 --project 参数，不使用 ScriptEngine.projects.open。'),
    },
    async (args: { projectPath?: string }) => {
      if (!launcher) {
        return textResponse(
          '当前为 headless 模式：每次工具调用都会独立启动 MetaFacture（--noUI）执行脚本，不需要也不能调用 launch_metafacture。'
        );
      }
      try {
        await launcher.launch(args.projectPath);
      } catch (err) {
        if (err instanceof ElevationRequiredError) {
          return textResponse((err as Error).message, true);
        }
        throw err;
      }
      const st = launcher.getStatus();
      return textResponse(
        `MetaFacture 已就绪（PID ${st.pid}，${st.adopted ? (st.attached ? 'attach 会话' : '接管了已有会话') : '新启动'}）。\n` +
          `会话目录: ${st.ipcDir}\n可直接调用工程/代码/编译/在线类工具。`
      );
    }
  );

  addTool(
    'shutdown_metafacture',
    "关闭由本服务管理的 MetaFacture 实例（默认连 attach 会话也关闭 MetaFacture 进程；closeWindow=false 时仅断开 watcher 保持窗口打开）。默认先检查未保存工程：若有未保存工程会拒绝并要求显式选择 unsavedChanges：'save'（保存后关闭）、'discard'（放弃修改直接关闭）或 'keep-open'（不关闭，保持现状）。",
    {
      unsavedChanges: z
        .enum(['ask', 'save', 'discard', 'keep-open'])
        .optional()
        .describe("遇到未保存工程时的处理方式：'ask'（默认，拒绝并要求显式选择）、'save'、'discard' 或 'keep-open'。"),
      closeWindow: z
        .boolean()
        .optional()
        .describe('是否同时结束 MetaFacture 进程：默认 true；attach 会话下传 false 则只断开 watcher 保持窗口打开。'),
    },
    async (args: { unsavedChanges?: UnsavedChoice; closeWindow?: boolean }) => {
      if (!launcher) {
        return textResponse('当前为 headless 模式，没有常驻的 MetaFacture 实例需要关闭。');
      }
      const res = await launcher.shutdown({
        unsavedChanges: args.unsavedChanges ?? 'ask',
        closeWindow: args.closeWindow ?? true,
      });
      return textResponse(res.message);
    }
  );

  addTool(
    'attach_metafacture',
    "接管用户手动以管理员身份打开的 MetaFacture。会自动生成接管脚本（%LOCALAPPDATA%\\MetaFacture-MCP\\attach-metafacture-mcp.py）并写入 MetaFacture 的 Script Commands（%PROGRAMDATA%\\MetaFacture\\Script Commands\\config.json，注册一键工具栏命令 \"MetaFacture MCP: attach\"）。当前窗口可立即用“工具 → 脚本 → 执行脚本文件...”运行该脚本；重启并在“工具 → 自定义”启用一次该工具栏命令后，以后每次手动打开点一下图标即可。脚本运行后直接调用任意 MCP 工具会自动接管（本工具也可带 waitSeconds 等待）。",
    {
      waitSeconds: z
        .number()
        .int()
        .min(0)
        .max(300)
        .optional()
        .describe('等待用户在 MetaFacture 中执行接管脚本的秒数（默认 0，只准备脚本/命令并返回指引；传入 30~120 会轮询并自动接管）。'),
    },
    async (args: { waitSeconds?: number }) => {
      if (!launcher) {
        return textResponse('当前为 headless 模式，不支持 attach_metafacture。');
      }
      if (launcher.getStatus().state === 'ready') {
        const st = launcher.getStatus();
        return textResponse(`已经连接到 MetaFacture（PID ${st.pid}，${st.attached ? 'attach 会话' : '由本服务启动/接管'}），无需重复 attach。`);
      }
      let scriptPath: string;
      let installInfo: AttachCommandInstallResult | null = null;
      let installError: string | null = null;
      try {
        scriptPath = writeAttachScript();
      } catch (err) {
        return textResponse(`生成 attach 脚本失败: ${(err as Error).message}`, true);
      }
      try {
        installInfo = installAttachCommand(scriptPath);
      } catch (err) {
        installError = (err as Error).message;
      }

      // 也许用户此前已经执行过脚本（或点击过工具栏命令）：先扫一遍已有会话
      if (await launcher.tryAdoptExistingSessions()) {
        const st = launcher.getStatus();
        return textResponse(`已接管 MetaFacture 会话（PID ${st.pid}，会话 ${st.sessionId}）。现在可以正常调用所有工具。`);
      }

      const waitSeconds = args.waitSeconds ?? 0;
      if (waitSeconds > 0) {
        const deadline = Date.now() + waitSeconds * 1000;
        while (Date.now() < deadline) {
          await new Promise((r) => setTimeout(r, 1000));
          if (await launcher.tryAdoptExistingSessions()) {
            const st = launcher.getStatus();
            return textResponse(
              `已接管 MetaFacture 会话（PID ${st.pid}，会话 ${st.sessionId}）。现在可以正常调用所有工具。`
            );
          }
        }
      }

      return textResponse(buildAttachGuide(scriptPath, installInfo, installError));
    }
  );

  // ═══════════════════════════════════════════════════════════════════════════
  //  2) 工程管理
  // ═══════════════════════════════════════════════════════════════════════════

  addTool(
    'create_project',
    `在指定路径新建一个 MetaFacture 工程。路径以 .approj 结尾时创建与“未命名2.approj”一致的 Application Project（二进制单应用工程，默认设备 "${DEFAULT_DEVICE_NAME}"，含 Device → Plc Logic → Application / Library Manager / PLC_PRG / Task Configuration / MainTask）；路径以 .mtproj 或 .project 结尾时创建普通工程。deviceName 可改成设备仓库里的名称关键字（先用 list_device_repository 查询准确名称）。工程已存在时会报错。`,
    {
      projectFilePath: z.string().describe(PROJECT_PATH_DESC),
      deviceName: z
        .string()
        .optional()
        .describe(`设备名称或名称子串（设备仓库匹配），默认 "${DEFAULT_DEVICE_NAME}"。`),
    },
    async (args: { projectFilePath: string; deviceName?: string }) => {
      const abs = resolvePath(args.projectFilePath, workspaceDir);
      const script = scriptManager.prepareScript('create_project', {
        PROJECT_FILE_PATH: pyPathValue(abs),
        DEVICE_NAME: pyRaw((args.deviceName ?? DEFAULT_DEVICE_NAME).trim()),
      });
      const res = await executor.executeScript(script, 180_000);
      return handleResult(res, `工程已创建: ${abs}（设备: ${args.deviceName ?? DEFAULT_DEVICE_NAME}）`);
    }
  );

  addTool(
    'open_project',
    '打开（或切换到）一个已存在的 MetaFacture 工程。若当前打开的是另一个工程且没有未保存修改会自动关闭它；若有未保存修改会拒绝切换，需先 save_project 或 close_project。',
    { projectFilePath: z.string().describe(PROJECT_PATH_DESC) },
    async (args: { projectFilePath: string }) => {
      const res = await runProjectScript('open_project', args, {}, ['ensure_project_open'], 180_000);
      return handleResult(res, `工程已打开: ${resolvePath(args.projectFilePath, workspaceDir)}`);
    }
  );

  addTool(
    'save_project',
    '保存指定的 MetaFacture 工程到其当前路径。',
    { projectFilePath: z.string().describe(PROJECT_PATH_DESC) },
    async (args: { projectFilePath: string }) => {
      const res = await runProjectScript('save_project', args, {}, ['ensure_project_open']);
      return handleResult(res, `工程已保存: ${args.projectFilePath}`);
    }
  );

  addTool(
    'save_project_as',
    '把当前工程另存为新路径（save_as）。可选设置/移除工程加密密码。',
    {
      projectFilePath: z.string().describe(PROJECT_PATH_DESC),
      newPath: z.string().describe('另存为的新路径（绝对路径或相对 workspace）。'),
      password: z.string().optional().describe('可选：设置新的工程加密密码（不传 = 保持原有加密设置）。'),
      removePassword: z.boolean().optional().describe('可选：true 表示取消工程加密（传 "__DISABLE__" 给底层 API）。'),
    },
    async (args: { projectFilePath: string; newPath: string; password?: string; removePassword?: boolean }) => {
      const absNew = resolvePath(args.newPath, workspaceDir);
      const passwordLiteral = args.removePassword ? pyLiteral('__DISABLE__') : pyLiteral(args.password ?? '');
      const res = await runProjectScript(
        'save_project_as',
        args,
        { NEW_PATH: pyPathValue(absNew), PASSWORD: passwordLiteral },
        ['ensure_project_open']
      );
      return handleResult(res, `工程已另存为: ${absNew}`);
    }
  );

  addTool(
    'close_project',
    '关闭指定的 MetaFacture 工程。saveFirst 默认 true（先保存再关闭）；传 saveFirst=false 会丢弃未保存的修改后关闭。',
    {
      projectFilePath: z.string().describe(PROJECT_PATH_DESC),
      saveFirst: z.boolean().optional().describe('是否在关闭前保存未保存的修改，默认 true。'),
    },
    async (args: { projectFilePath: string; saveFirst?: boolean }) => {
      const res = await runProjectScript(
        'close_project',
        args,
        { SAVE_FIRST: pyBool(args.saveFirst ?? true) },
        ['ensure_project_open']
      );
      return handleResult(res, `工程已关闭: ${args.projectFilePath}`);
    }
  );

  addTool(
    'get_project_info',
    '返回工程概要信息（工程名、路径、是否已修改、对象数量等，由脚本从 ScriptEngine 读取）。',
    { projectFilePath: z.string().describe(PROJECT_PATH_DESC) },
    async (args: { projectFilePath: string }) => {
      const res = await runProjectScript('get_project_info', args, {}, ['ensure_project_open']);
      return handleRawResult(res);
    }
  );

  addTool(
    'get_project_structure',
    '以树形文本返回工程结构（各节点的名称、类型、路径）。创建/修改对象前可用它确认准确的 POU 路径。',
    { projectFilePath: z.string().describe(PROJECT_PATH_DESC) },
    async (args: { projectFilePath: string }) => {
      const res = await runProjectScript('get_project_structure', args, {}, ['ensure_project_open']);
      return handleRawResult(res);
    }
  );

  addTool(
    'clean_all',
    '对工程执行“全部清理”（Clean All），清除编译产物。',
    { projectFilePath: z.string().describe(PROJECT_PATH_DESC), applicationPath: z.string().optional().describe(APP_PATH_DESC) },
    async (args: { projectFilePath: string; applicationPath?: string }) => {
      const res = await runProjectScript('clean_all', args, {}, ['ensure_project_open', 'select_application']);
      return handleResult(res, `已执行 Clean All: ${args.projectFilePath}`);
    }
  );

  const parseAndFormatCompile = (res: IpcResult, projectFilePath: string): ToolResponse => {
    const success = res.success && res.output.includes('SCRIPT_SUCCESS');
    if (!success) {
      return textResponse(`启动编译失败: ${projectFilePath}\n${res.output}${res.error ? `\nError: ${res.error}` : ''}`, true);
    }
    const messages = extractCompileMessages(res.output);
    if (messages.length > 0) {
      const errors = messages.filter((m) => m.severity.toLowerCase() === 'error');
      const warnings = messages.filter((m) => m.severity.toLowerCase() === 'warning');
      let message = `编译完成: ${projectFilePath}\n${errors.length} 个错误，${warnings.length} 个警告。`;
      if (errors.length > 0) message += `\n\n错误:\n${formatCompileMessages(errors)}`;
      if (warnings.length > 0) message += `\n\n警告:\n${formatCompileMessages(warnings)}`;
      return textResponse(message, errors.length > 0);
    }
    let message = `已触发编译: ${projectFilePath}`;
    const hasCompileErrors = res.output.includes('Compile complete --') && !/ 0 error\(s\),/.test(res.output);
    if (hasCompileErrors) {
      message += '\n警告: 编译报告了错误，请调用 get_compile_messages 查看详情。';
      return textResponse(message, true);
    }
    return textResponse(message, false);
  };

  addTool(
    'compile_project',
    '编译（Build）工程中的活动应用。成功时返回结构化编译消息（错误/警告的数量与明细）；有 error 级消息时返回 isError=true。多设备工程可用 applicationPath 指定应用。若希望编译失败时自动识别缺失库并添加后重试，使用 compile_with_auto_libs。',
    { projectFilePath: z.string().describe(PROJECT_PATH_DESC), applicationPath: z.string().optional().describe(APP_PATH_DESC) },
    async (args: { projectFilePath: string; applicationPath?: string }) => {
      const res = await runProjectScript(
        'compile_project',
        args,
        {},
        ['ensure_project_open', 'select_application'],
        300_000
      );
      return parseAndFormatCompile(res, args.projectFilePath);
    }
  );

  addTool(
    'compile_with_auto_libs',
    '编译工程并在失败时自动补齐缺失库：解析编译错误中的「不能打开库 #X」与常见标准类型（TON/TOF/R_TRIG/F_TRIG/CTU 等→Standard，SysTime→SysTime），调用 add_library 添加到活动应用，最多重试 2 轮，最后返回编译结果与自动添加记录。适用于 SysTime/Util/专用库缺失导致的编译失败；若遇到占位符重定向表缺失（占位符库 X 不能被解析），会给出 metafacture://pitfalls 排查提示。',
    {
      projectFilePath: z.string().describe(PROJECT_PATH_DESC),
      applicationPath: z.string().optional().describe(APP_PATH_DESC),
      maxRounds: z.number().int().min(0).max(3).optional().describe('自动添加库后最多重编译轮数，默认 2。'),
    },
    async (args: { projectFilePath: string; applicationPath?: string; maxRounds?: number }) => {
      const maxRounds = args.maxRounds ?? 2;
      const added: string[] = [];
      const log: string[] = [];
      let lastRes: IpcResult | undefined;
      let lastMessages: CompileMessage[] = [];
      let lastParseError = '';

      const inferMissing = (messages: CompileMessage[]): string[] => {
        const found = new Set<string>();
        const text = messages.map((m) => m.text).join('\n');
        const libPatterns = [
          /不能打开库\s*['"]([^'"]+)['"]/g,
          /Cannot open library\s*['"]([^'"]+)['"]/gi,
          /Library\s+['"]([^'"]+)['"]\s+could not be opened/gi,
        ];
        for (const re of libPatterns) {
          let m: RegExpExecArray | null;
          while ((m = re.exec(text))) {
            const name = m[1].replace(/^#/, '').trim();
            if (name) found.add(name);
          }
        }
        if (/\b(?:TON|TOF|TP|R_TRIG|F_TRIG|CTU|CTD|CTUD|SR|RS)\b/.test(text)) found.add('Standard');
        if (/\bSysTime(?:Rtc)?\b/.test(text)) found.add('SysTime');
        if (/\b(?:StrTo\w+|String\w*|CONCAT|INSERT|DELETE|REPLACE|LEFT|RIGHT|MID|LEN|FIND)\b/.test(text)) found.add('Standard');
        if (/\bMC_(?:Power|Reset|Home|MoveAbsolute|MoveRelative|Stop|ReadStatus|ReadActualPosition)\b/.test(text)) found.add('SM3_Basic');
        return [...found].filter((n) => !/^(System_|SM3_|Mt_|IoStandard|3SLicense|CAA|SysTask|Cmp)/.test(n) || n === 'SM3_Basic');
      };

      const compileOnce = async (): Promise<CompileMessage[] | null> => {
        lastRes = await runProjectScript(
          'compile_project',
          { projectFilePath: args.projectFilePath, applicationPath: args.applicationPath },
          {},
          ['ensure_project_open', 'select_application'],
          300_000
        );
        if (!(lastRes.success && lastRes.output.includes('SCRIPT_SUCCESS'))) {
          lastParseError = `启动编译失败: ${lastRes.output}${lastRes.error ? `\nError: ${lastRes.error}` : ''}`;
          return null;
        }
        lastMessages = extractCompileMessages(lastRes.output);
        return lastMessages;
      };

      let messages = await compileOnce();
      if (messages === null) return textResponse(lastParseError, true);

      for (let round = 0; round < maxRounds; round++) {
        const errorMessages = lastMessages.filter((m) => m.severity.toLowerCase() === 'error');
        if (errorMessages.length === 0) break;
        const missing = inferMissing(errorMessages);
        const toAdd = missing.filter((n) => !added.includes(n));
        if (toAdd.length === 0) break;
        for (const lib of toAdd) {
          log.push(`第 ${round + 1} 轮：检测到缺失库，自动添加 '${lib}' …`);
          const addRes = await runProjectScript(
            'add_library',
            { projectFilePath: args.projectFilePath, applicationPath: args.applicationPath },
            { LIBRARY_NAME: pyRaw(lib), USE_DIRECT: '0', FORCE_DUP: '0', ALLOW_UNRESOLVED: '0' },
            ['ensure_project_open', 'select_application'],
            180_000
          );
          if (addRes.success && addRes.output.includes('SCRIPT_SUCCESS')) {
            added.push(lib);
            log.push(`  ✓ 已添加 '${lib}'`);
          } else {
            log.push(`  ✗ 添加 '${lib}' 失败：${stripDebug(addRes.output).slice(0, 400)}`);
          }
        }
        messages = await compileOnce();
        if (messages === null) return textResponse(`${lastParseError}\n\n自动加库记录:\n${log.join('\n')}`, true);
      }

      const errors = lastMessages.filter((m) => m.severity.toLowerCase() === 'error');
      const warnings = lastMessages.filter((m) => m.severity.toLowerCase() === 'warning');
      let msg = `编译完成（自动加库模式）: ${args.projectFilePath}\n${errors.length} 个错误，${warnings.length} 个警告。`;
      if (added.length > 0) msg += `\n自动添加的库: ${added.join(', ')}`;
      if (log.length > 0) msg += `\n\n自动加库记录:\n${log.join('\n')}`;
      if (errors.length > 0) {
        msg += `\n\n错误:\n${formatCompileMessages(errors)}`;
        if (errors.some((e) => /占位符库.*不能被解析|placeholder.*cannot be resolved/i.test(e.text))) {
          msg += '\n\n提示：出现「占位符库 X 不能被解析」通常不是缺少 add_library，而是活动应用的 Library Manager 的 PlaceholderRedirectionTable 缺少映射。请不要反复添加重复占位符；参见资源 metafacture://pitfalls（PlaceholderRedirectionTable 合并修复）。';
        }
      }
      if (warnings.length > 0) msg += `\n\n警告:\n${formatCompileMessages(warnings)}`;
      return textResponse(msg, errors.length > 0);
    }
  );

  addTool(
    'get_compile_messages',
    '读取最近一次编译的消息（不重新编译）。',
    { projectFilePath: z.string().describe(PROJECT_PATH_DESC), applicationPath: z.string().optional().describe(APP_PATH_DESC) },
    async (args: { projectFilePath: string; applicationPath?: string }) => {
      const res = await runProjectScript(
        'get_compile_messages',
        args,
        {},
        ['ensure_project_open', 'select_application']
      );
      const success = res.success && res.output.includes('SCRIPT_SUCCESS');
      if (!success) return handleRawResult(res);
      const messages = extractCompileMessages(res.output);
      if (messages.length === 0) return textResponse(stripDebug(res.output));
      const errors = messages.filter((m) => m.severity.toLowerCase() === 'error');
      const warnings = messages.filter((m) => m.severity.toLowerCase() === 'warning');
      let message = `编译消息: ${args.projectFilePath}\n${errors.length} 个错误，${warnings.length} 个警告。`;
      if (errors.length > 0) message += `\n\n错误:\n${formatCompileMessages(errors)}`;
      if (warnings.length > 0) message += `\n\n警告:\n${formatCompileMessages(warnings)}`;
      return textResponse(message, errors.length > 0);
    }
  );

  addTool(
    'export_plcopen_xml',
    '把工程（或 objectPath 指定的子树）导出为 PLCopen XML（export_xml）。',
    {
      projectFilePath: z.string().describe(PROJECT_PATH_DESC),
      exportPath: z.string().describe('导出目标 .xml 文件路径。'),
      objectPath: z.string().optional().describe("可选：只导出该对象（如 'Application/PLC_PRG'）；省略则导出工程顶层全部对象。"),
      recursive: z.boolean().optional().describe('是否递归导出子对象，默认 true。'),
    },
    async (args: { projectFilePath: string; exportPath: string; objectPath?: string; recursive?: boolean }) => {
      const absExport = resolvePath(args.exportPath, workspaceDir);
      const res = await runProjectScript(
        'export_plcopen_xml',
        args,
        {
          EXPORT_PATH: pyPathValue(absExport),
          OBJECT_PATH: pyRaw(sanitizePouPath(args.objectPath ?? '')),
          RECURSIVE: pyBool(args.recursive ?? true),
        },
        ['ensure_project_open', 'find_object_by_path']
      );
      return handleResult(res, `已导出 PLCopen XML: ${absExport}`);
    }
  );

  addTool(
    'import_plcopen_xml',
    '从 PLCopen XML 文件导入对象到工程（import_xml），可指定父对象路径与是否导入文件夹结构。',
    {
      projectFilePath: z.string().describe(PROJECT_PATH_DESC),
      importPath: z.string().describe('要导入的 .xml 文件路径。'),
      parentObjectPath: z.string().optional().describe('可选：导入到哪个对象之下（如 \'Application\'）；省略 = 工程顶层。'),
      importFolderStructure: z.boolean().optional().describe('是否保留/导入 XML 中的文件夹结构，默认 true。'),
    },
    async (args: { projectFilePath: string; importPath: string; parentObjectPath?: string; importFolderStructure?: boolean }) => {
      const absImport = resolvePath(args.importPath, workspaceDir);
      const res = await runProjectScript(
        'import_plcopen_xml',
        args,
        {
          IMPORT_PATH: pyPathValue(absImport),
          IMPORT_FOLDER_STRUCTURE: pyBool(args.importFolderStructure ?? true),
          PARENT_OBJECT_PATH: pyPathValue(args.parentObjectPath ?? ''),
        },
        ['ensure_project_open', 'find_object_by_path']
      );
      return handleResult(res, `已导入 PLCopen XML: ${absImport}`);
    }
  );

  // ═══════════════════════════════════════════════════════════════════════════
  //  3) POU / DUT / GVL 代码编辑
  // ═══════════════════════════════════════════════════════════════════════════

  addTool(
    'get_pou_code',
    '读取指定 POU / DUT / GVL / Method / Property 的声明（declaration）与实现（implementation）文本。',
    {
      projectFilePath: z.string().describe(PROJECT_PATH_DESC),
      pouPath: z.string().describe("对象完整相对路径，例如 'Application/PLC_PRG' 或 'Application/FB_Motor/Method1'。"),
    },
    async (args: { projectFilePath: string; pouPath: string }) => {
      const res = await runProjectScript(
        'get_pou_code',
        args,
        { POU_FULL_PATH: pyRaw(sanitizePouPath(args.pouPath)) },
        ['ensure_project_open', 'find_object_by_path']
      );
      return handleRawResult(res);
    }
  );

  addTool(
    'get_all_pou_code',
    '导出工程中所有文本对象（POU、Method、Property、DUT、GVL、Action 等）的声明与实现代码。用于全局代码审查或备份。',
    { projectFilePath: z.string().describe(PROJECT_PATH_DESC) },
    async (args: { projectFilePath: string }) => {
      const res = await runProjectScript('get_all_pou_code', args, {}, ['ensure_project_open'], 180_000);
      return handleRawResult(res);
    }
  );

  addTool(
    'create_pou',
    '在工程中新建 Program / FunctionBlock / Function 类型的 POU。可在同一次调用中通过 declarationCode / implementationCode 写入完整 ST 代码（推荐）；language 支持 ST、LD、FBD、SFC、IL、CFC（默认 ST）。创建成功后自动保存工程。写 ST 前请读取资源 metafacture://st-style-guide。',
    {
      projectFilePath: z.string().describe(PROJECT_PATH_DESC),
      applicationPath: z.string().optional().describe(APP_PATH_DESC),
      name: z.string().describe('新 POU 的名称（合法的 IEC 标识符）。'),
      type: z.enum(['Program', 'FunctionBlock', 'Function']).describe('POU 类型：Program / FunctionBlock / Function。'),
      language: z
        .string()
        .optional()
        .describe("实现语言：ST（默认）、LD、FBD、SFC、IL、CFC。declarationCode/implementationCode 仅对 ST 生效。"),
      parentPath: z.string().describe("父对象路径，例如 'Application' 或 'Application/MyFolder'。"),
      declarationCode: z.string().optional().describe('完整声明部分（PROGRAM/ FUNCTION_BLOCK ... VAR ... END_VAR）的 ST 代码。'),
      implementationCode: z.string().optional().describe('完整实现部分（逻辑主体）的 ST 代码。'),
    },
    async (args: {
      projectFilePath: string;
      applicationPath?: string;
      name: string;
      type: string;
      language?: string;
      parentPath: string;
      declarationCode?: string;
      implementationCode?: string;
    }) => {
      const warnings = findReservedIecIdentifiers(args.declarationCode);
      if (warnings.length > 0) {
        return textResponse(`已拒绝：declarationCode 中存在不合法的 IEC 标识符，POU 未创建。请修改后重试。\n\n  - ${warnings.join('\n  - ')}`, true);
      }
      const sanParent = sanitizePouPath(args.parentPath);
      const res = await runProjectScript(
        'create_pou',
        args,
        {
          POU_NAME: pyRaw(args.name.trim()),
          POU_TYPE_STR: pyRaw(args.type),
          IMPL_LANGUAGE_STR: pyRaw((args.language ?? 'ST').trim().toUpperCase()),
          PARENT_PATH: pyRaw(sanParent),
          DECLARATION_CONTENT: pyTriple(args.declarationCode ?? ''),
          IMPLEMENTATION_CONTENT: pyTriple(args.implementationCode ?? ''),
          SET_DECLARATION: pyBool(args.declarationCode !== undefined),
          SET_IMPLEMENTATION: pyBool(args.implementationCode !== undefined),
        },
        ['ensure_project_open', 'select_application', 'find_object_by_path']
      );
      return handleResult(
        res,
        `POU '${args.name}' 已创建于 '${sanParent}'（${args.type}，${(args.language ?? 'ST').toUpperCase()}）并已保存。`
      );
    }
  );

  addTool(
    'create_pou_batch',
    '一次调用批量创建多个 Program / FunctionBlock / Function POU（每个可带 declarationCode / implementationCode），全部创建完成后只保存一次工程，比逐个调用 create_pou 快数倍到数十倍。单个 POU 失败时继续创建其余项，并在结果中列出失败项。',
    {
      projectFilePath: z.string().describe(PROJECT_PATH_DESC),
      applicationPath: z.string().optional().describe(APP_PATH_DESC),
      parentPath: z.string().optional().describe("父对象路径，例如 'Application' 或 'Application/MyFolder'；默认 'Application'。"),
      pous: z
        .array(
          z.object({
            name: z.string().describe('POU 名称（合法的 IEC 标识符）。'),
            type: z.enum(['Program', 'FunctionBlock', 'Function']).describe('POU 类型。'),
            language: z.string().optional().describe('实现语言：ST（默认）、LD、FBD、SFC、IL、CFC。'),
            declarationCode: z.string().optional().describe('完整声明部分 ST 代码。'),
            implementationCode: z.string().optional().describe('完整实现部分 ST 代码。'),
          })
        )
        .min(1)
        .max(200)
        .describe('要创建的 POU 列表（最多 200 个）。'),
      saveProject: z.boolean().optional().describe('创建完成后是否保存工程，默认 true。'),
    },
    async (args: {
      projectFilePath: string;
      applicationPath?: string;
      parentPath?: string;
      pous: Array<{
        name: string;
        type: 'Program' | 'FunctionBlock' | 'Function';
        language?: string;
        declarationCode?: string;
        implementationCode?: string;
      }>;
      saveProject?: boolean;
    }) => {
      const reserved: string[] = [];
      for (const p of args.pous) {
        const warnings = findReservedIecIdentifiers(p.declarationCode);
        if (warnings.length > 0) reserved.push(`${p.name}: ${warnings.join(', ')}`);
      }
      if (reserved.length > 0) {
        return textResponse(`已拒绝：以下 POU 的 declarationCode 含不合法的 IEC 标识符，未创建任何 POU。\n\n  - ${reserved.join('\n  - ')}`, true);
      }
      const sanParent = sanitizePouPath((args.parentPath ?? 'Application').trim() || 'Application');
      const items = args.pous.map((p) => ({
        name: p.name.trim(),
        type: p.type,
        language: (p.language ?? 'ST').trim().toUpperCase(),
        ...(p.declarationCode !== undefined ? { declarationCode: p.declarationCode } : {}),
        ...(p.implementationCode !== undefined ? { implementationCode: p.implementationCode } : {}),
      }));
      const res = await runProjectScript(
        'create_pou_batch',
        args,
        {
          POUS_JSON: pyLiteral(JSON.stringify(items)),
          PARENT_PATH: pyRaw(sanParent),
          SAVE_PROJECT: pyBool(args.saveProject !== false),
        },
        ['ensure_project_open', 'select_application', 'find_object_by_path'],
        180_000
      );
      return handleRawResult(res);
    }
  );

  addTool(
    'set_pou_code',
    '设置指定 POU / Method / Property 的声明和/或实现代码（textual_declaration / textual_implementation 的 replace）。只修改传入的部分，成功后自动保存工程。',
    {
      projectFilePath: z.string().describe(PROJECT_PATH_DESC),
      pouPath: z.string().describe("对象完整相对路径，例如 'Application/PLC_PRG'。"),
      declarationCode: z.string().optional().describe('声明部分代码；省略则不修改。'),
      implementationCode: z.string().optional().describe('实现部分代码；省略则不修改。'),
    },
    async (args: { projectFilePath: string; pouPath: string; declarationCode?: string; implementationCode?: string }) => {
      if (args.declarationCode === undefined && args.implementationCode === undefined) {
        return textResponse('错误：declarationCode 与 implementationCode 至少提供一个。', true);
      }
      const warnings = findReservedIecIdentifiers(args.declarationCode);
      if (warnings.length > 0) {
        return textResponse(`已拒绝：declarationCode 中存在不合法的 IEC 标识符，工程未被修改。请修改后重试。\n\n  - ${warnings.join('\n  - ')}`, true);
      }
      const sanPou = sanitizePouPath(args.pouPath);
      const res = await runProjectScript(
        'set_pou_code',
        args,
        {
          POU_FULL_PATH: pyRaw(sanPou),
          DECLARATION_CONTENT: pyTriple(args.declarationCode ?? ''),
          IMPLEMENTATION_CONTENT: pyTriple(args.implementationCode ?? ''),
          SET_DECLARATION: pyBool(args.declarationCode !== undefined),
          SET_IMPLEMENTATION: pyBool(args.implementationCode !== undefined),
        },
        ['ensure_project_open', 'find_object_by_path']
      );
      return handleResult(res, `'${sanPou}' 的代码已更新并保存。`);
    }
  );

  addTool(
    'create_dut',
    '在工程中新建自定义数据类型 DUT（Structure / Enumeration / Union / Alias）。可在 declarationCode 中直接给出完整的 TYPE ... END_TYPE 声明（推荐）。创建成功后自动保存工程。',
    {
      projectFilePath: z.string().describe(PROJECT_PATH_DESC),
      applicationPath: z.string().optional().describe(APP_PATH_DESC),
      name: z.string().describe('DUT 名称（合法的 IEC 标识符）。'),
      dutType: z.enum(['Structure', 'Enumeration', 'Union', 'Alias', 'struct', 'enum']).describe('DUT 类型。'),
      parentPath: z.string().describe("父对象路径，例如 'Application'。"),
      declarationCode: z.string().optional().describe('完整的 TYPE ... END_TYPE 声明代码；省略则保留 IDE 默认占位。'),
    },
    async (args: {
      projectFilePath: string;
      applicationPath?: string;
      name: string;
      dutType: string;
      parentPath: string;
      declarationCode?: string;
    }) => {
      const warnings = findReservedIecIdentifiers(args.declarationCode);
      if (warnings.length > 0) {
        return textResponse(`已拒绝：declarationCode 中存在不合法的 IEC 标识符，DUT 未创建。请修改后重试。\n\n  - ${warnings.join('\n  - ')}`, true);
      }
      const sanParent = sanitizePouPath(args.parentPath);
      const res = await runProjectScript(
        'create_dut',
        args,
        {
          DUT_NAME: pyRaw(args.name.trim()),
          DUT_TYPE_STR: pyRaw(args.dutType),
          PARENT_PATH: pyRaw(sanParent),
          DECLARATION_CONTENT: pyTriple(args.declarationCode ?? ''),
          SET_DECLARATION: pyBool(args.declarationCode !== undefined),
        },
        ['ensure_project_open', 'select_application', 'find_object_by_path']
      );
      return handleResult(res, `DUT '${args.name}'（${args.dutType}）已创建于 '${sanParent}' 并已保存。`);
    }
  );

  addTool(
    'create_gvl',
    '在工程中新建全局变量表 GVL。可在 declarationCode 中传入完整声明（VAR_GLOBAL ... END_VAR）。创建成功后自动保存工程。',
    {
      projectFilePath: z.string().describe(PROJECT_PATH_DESC),
      applicationPath: z.string().optional().describe(APP_PATH_DESC),
      name: z.string().describe('GVL 名称（合法的 IEC 标识符）。'),
      parentPath: z.string().describe("父对象路径，例如 'Application'。"),
      declarationCode: z.string().optional().describe('GVL 声明代码（例如 VAR_GLOBAL ... END_VAR）。'),
    },
    async (args: { projectFilePath: string; applicationPath?: string; name: string; parentPath: string; declarationCode?: string }) => {
      const sanParent = sanitizePouPath(args.parentPath);
      const res = await runProjectScript(
        'create_gvl',
        args,
        {
          GVL_NAME: pyRaw(args.name.trim()),
          PARENT_PATH: pyRaw(sanParent),
          DECLARATION_CONTENT: pyTriple(args.declarationCode ?? ''),
        },
        ['ensure_project_open', 'select_application', 'find_object_by_path']
      );
      return handleResult(res, `GVL '${args.name}' 已创建于 '${sanParent}' 并已保存。`);
    }
  );

  addTool(
    'create_method',
    '在指定 Function Block（或 Program）下新建 Method，可在同一次调用中写入 declarationCode / implementationCode（ST）。创建成功后自动保存工程。',
    {
      projectFilePath: z.string().describe(PROJECT_PATH_DESC),
      parentPouPath: z.string().describe("父功能块路径，例如 'Application/FB_Motor'。"),
      methodName: z.string().describe('方法名称（合法的 IEC 标识符）。'),
      returnType: z.string().optional().describe('返回值类型，例如 BOOL、INT；无返回值可省略或传空串。'),
      declarationCode: z.string().optional().describe('声明部分代码（VAR_INPUT / VAR_OUTPUT / VAR ... END_VAR）。'),
      implementationCode: z.string().optional().describe('实现部分 ST 代码。'),
    },
    async (args: {
      projectFilePath: string;
      parentPouPath: string;
      methodName: string;
      returnType?: string;
      declarationCode?: string;
      implementationCode?: string;
    }) => {
      const sanParent = sanitizePouPath(args.parentPouPath);
      const res = await runProjectScript(
        'create_method',
        args,
        {
          PARENT_POU_FULL_PATH: pyRaw(sanParent),
          METHOD_NAME: pyRaw(args.methodName.trim()),
          RETURN_TYPE: pyRaw((args.returnType ?? '').trim()),
          LANG_GUID_STR: '',
          DECLARATION_CONTENT: pyTriple(args.declarationCode ?? ''),
          IMPLEMENTATION_CONTENT: pyTriple(args.implementationCode ?? ''),
          SET_DECLARATION: pyBool(args.declarationCode !== undefined),
          SET_IMPLEMENTATION: pyBool(args.implementationCode !== undefined),
        },
        ['ensure_project_open', 'find_object_by_path']
      );
      return handleResult(res, `方法 '${args.methodName}' 已创建于 '${sanParent}' 并已保存。`);
    }
  );

  addTool(
    'create_property',
    '在指定 Function Block POU 下新建 Property（属性，包含 Get/Set 访问器）。',
    {
      projectFilePath: z.string().describe(PROJECT_PATH_DESC),
      parentPouPath: z.string().describe("父功能块路径，例如 'Application/FB_Motor'。"),
      propertyName: z.string().describe('属性名称（合法的 IEC 标识符）。'),
      propertyType: z.string().describe("属性的数据类型，例如 'BOOL'、'INT'、'REAL' 或自定义 DUT 名。"),
    },
    async (args: { projectFilePath: string; parentPouPath: string; propertyName: string; propertyType: string }) => {
      const sanParent = sanitizePouPath(args.parentPouPath);
      const res = await runProjectScript(
        'create_property',
        args,
        {
          PARENT_POU_FULL_PATH: pyRaw(sanParent),
          PROPERTY_NAME: pyRaw(args.propertyName.trim()),
          PROPERTY_TYPE: pyRaw(args.propertyType.trim()),
          LANG_GUID_STR: '',
        },
        ['ensure_project_open', 'find_object_by_path']
      );
      return handleResult(res, `属性 '${args.propertyName}'（${args.propertyType}）已创建于 '${sanParent}' 并已保存。`);
    }
  );

  addTool(
    'create_folder',
    '在 Application 或指定父对象下新建文件夹（Folder），用于组织 POU/DUT/GVL。',
    {
      projectFilePath: z.string().describe(PROJECT_PATH_DESC),
      applicationPath: z.string().optional().describe(APP_PATH_DESC),
      parentPath: z.string().describe("父对象路径，例如 'Application'。"),
      folderName: z.string().describe('文件夹名称。'),
    },
    async (args: { projectFilePath: string; applicationPath?: string; parentPath: string; folderName: string }) => {
      const sanParent = sanitizePouPath(args.parentPath);
      const res = await runProjectScript(
        'create_folder',
        args,
        { PARENT_PATH: pyRaw(sanParent), FOLDER_NAME: pyRaw(args.folderName.trim()) },
        ['ensure_project_open', 'select_application', 'find_object_by_path']
      );
      return handleResult(res, `文件夹 '${args.folderName}' 已创建于 '${sanParent}' 并已保存。`);
    }
  );

  addTool(
    'delete_object',
    '删除工程中的指定对象（POU、DUT、GVL、Method、Folder 等）。不可撤销；成功后自动保存工程。',
    {
      projectFilePath: z.string().describe(PROJECT_PATH_DESC),
      objectPath: z.string().describe("要删除对象的完整相对路径，例如 'Application/OldPOU'。"),
    },
    async (args: { projectFilePath: string; objectPath: string }) => {
      const sanPath = sanitizePouPath(args.objectPath);
      const res = await runProjectScript(
        'delete_object',
        args,
        { OBJECT_PATH: pyRaw(sanPath) },
        ['ensure_project_open', 'find_object_by_path']
      );
      return handleResult(res, `对象 '${sanPath}' 已删除并保存。`);
    }
  );

  addTool(
    'rename_object',
    '重命名工程中的指定对象。updateReferences 默认 false；为 true 时尝试在工程文本代码中同步替换旧标识符的引用（按词边界，可能误伤注释/字符串，改完请编译验证）。',
    {
      projectFilePath: z.string().describe(PROJECT_PATH_DESC),
      objectPath: z.string().describe("对象完整相对路径，例如 'Application/OldName'。"),
      newName: z.string().describe('新名称（合法的 IEC 标识符）。'),
      updateReferences: z.boolean().optional().describe('是否同步更新工程文本代码中的引用，默认 false。'),
    },
    async (args: { projectFilePath: string; objectPath: string; newName: string; updateReferences?: boolean }) => {
      const sanPath = sanitizePouPath(args.objectPath);
      const res = await runProjectScript(
        'rename_object',
        args,
        {
          OBJECT_PATH: pyRaw(sanPath),
          NEW_NAME: pyRaw(args.newName.trim()),
          UPDATE_REFERENCES: args.updateReferences ? '1' : '0',
        },
        ['ensure_project_open', 'find_object_by_path']
      );
      return handleResult(res, `对象 '${sanPath}' 已重命名为 '${args.newName}' 并保存。`);
    }
  );

  addTool(
    'move_object',
    '把对象移动到另一个父节点下（可指定插入索引 newIndex，默认追加到末尾）。',
    {
      projectFilePath: z.string().describe(PROJECT_PATH_DESC),
      objectPath: z.string().describe("要移动的对象完整相对路径。"),
      newParentPath: z.string().describe("新的父对象路径（空字符串表示工程根）。"),
      newIndex: z.number().int().min(0).optional().describe('在新父节点中的插入位置（0 起）；省略 = 追加到末尾。'),
    },
    async (args: { projectFilePath: string; objectPath: string; newParentPath: string; newIndex?: number }) => {
      const sanObj = sanitizePouPath(args.objectPath);
      const sanParent = sanitizePouPath(args.newParentPath ?? '');
      const res = await runProjectScript(
        'move_object',
        args,
        {
          OBJECT_PATH: pyRaw(sanObj),
          NEW_PARENT_PATH: pyRaw(sanParent),
          NEW_INDEX: args.newIndex === undefined ? '-1' : String(args.newIndex),
        },
        ['ensure_project_open', 'find_object_by_path']
      );
      return handleResult(res, `对象 '${sanObj}' 已移动到 '${sanParent || '(工程根)'}' 并保存。`);
    }
  );

  addTool(
    'find_references',
    '在整个工程的文本代码（POU/DUT/GVL/Method/Property/Action 的声明与实现）中查找某个标识符的所有引用。CODESYS 没有原生跨引用 API，这里用词法扫描实现，不搜索图形化语言。',
    {
      projectFilePath: z.string().describe(PROJECT_PATH_DESC),
      name: z.string().describe('要查找的标识符名称。'),
      maxResults: z.number().int().min(1).max(2000).optional().describe('最多返回多少条引用，默认 200。'),
    },
    async (args: { projectFilePath: string; name: string; maxResults?: number }) => {
      const res = await runProjectScript(
        'find_references',
        args,
        { NAME_PY: pyLiteral(args.name.trim()), MAX_RESULTS: String(args.maxResults ?? 200) },
        ['ensure_project_open', 'st_identifiers'],
        180_000
      );
      return handleRawResult(res);
    }
  );

  addTool(
    'rename_symbol',
    '在工程文本代码中重命名一个标识符（含同名对象本身）。默认 dryRun=true 只报告将要修改的位置，不写工程；传 dryRun=false 才真正修改并保存。可用 objects 限定只在这些对象路径前缀内重命名。',
    {
      projectFilePath: z.string().describe(PROJECT_PATH_DESC),
      oldName: z.string().describe('原标识符名称。'),
      newName: z.string().describe('新标识符名称（合法的 IEC 标识符，且不能与工程中已有名称冲突）。'),
      dryRun: z.boolean().optional().describe('默认 true：只报告变更；false：真正修改并保存。'),
      objects: z.array(z.string()).optional().describe('可选：限定作用范围的对象路径列表（前缀匹配）；省略 = 整个工程。'),
    },
    async (args: { projectFilePath: string; oldName: string; newName: string; dryRun?: boolean; objects?: string[] }) => {
      const dryRun = args.dryRun !== false;
      const res = await runProjectScript(
        'rename_symbol',
        args,
        {
          OLD_PY: pyLiteral(args.oldName.trim()),
          NEW_PY: pyLiteral(args.newName.trim()),
          DRY_RUN: pyBool(dryRun),
          OBJECTS_PY: pyStrList((args.objects ?? []).map((o) => sanitizePouPath(o))),
        },
        ['ensure_project_open', 'st_identifiers'],
        180_000
      );
      return handleRawResult(res);
    }
  );

  // ═══════════════════════════════════════════════════════════════════════════
  //  4) 应用 / 任务 / 库 / 设备仓库 / 仿真
  // ═══════════════════════════════════════════════════════════════════════════

  addTool(
    'list_applications',
    '列出工程中的所有应用对象及其路径、所属设备、是否 active。多设备工程里配合 applicationPath 使用。',
    { projectFilePath: z.string().describe(PROJECT_PATH_DESC) },
    async (args: { projectFilePath: string }) => {
      const res = await runProjectScript('list_applications', args, {}, ['ensure_project_open', 'select_application']);
      return handleRawResult(res);
    }
  );

  addTool(
    'list_tasks',
    '列出活动应用（或 applicationPath 指定的应用）的任务配置及其任务（名称、类型、周期、优先级等）。',
    projectFilePathShapeWithApp(),
    async (args: { projectFilePath: string; applicationPath?: string }) => {
      const res = await runProjectScript('list_tasks', args, {}, ['ensure_project_open', 'select_application']);
      return handleRawResult(res);
    }
  );

  function projectFilePathShapeWithApp(): Record<string, z.ZodTypeAny> {
    return projectShape({}, true);
  }

  addTool(
    'create_task',
    "在任务配置中新建一个任务（默认创建不绑定具体 POU）。创建后可用 add_pou_to_task 把 Program 加入该任务的调用列表。",
    {
      projectFilePath: z.string().describe(PROJECT_PATH_DESC),
      applicationPath: z.string().optional().describe(APP_PATH_DESC),
      taskName: z.string().describe('新任务的名称（如 MainTask2）。'),
    },
    async (args: { projectFilePath: string; applicationPath?: string; taskName: string }) => {
      const res = await runProjectScript(
        'create_task',
        args,
        { TASK_NAME: pyRaw(args.taskName.trim()) },
        ['ensure_project_open', 'select_application']
      );
      return handleResult(res, `任务 '${args.taskName}' 已创建并保存。`);
    }
  );

  addTool(
    'add_pou_to_task',
    '把指定名称的 Program POU 加入（或插入到指定位置）某任务的调用列表。',
    {
      projectFilePath: z.string().describe(PROJECT_PATH_DESC),
      applicationPath: z.string().optional().describe(APP_PATH_DESC),
      taskName: z.string().describe('目标任务名称（例如 MainTask）。'),
      pouName: z.string().describe('要加入的 Program POU 名称（例如 PLC_PRG）。'),
      insertIndex: z.number().int().min(0).optional().describe('可选：插入到调用列表的 0 基索引位置；省略 = 追加到末尾。'),
    },
    async (args: { projectFilePath: string; applicationPath?: string; taskName: string; pouName: string; insertIndex?: number }) => {
      const res = await runProjectScript(
        'add_pou_to_task',
        args,
        {
          TASK_NAME: pyRaw(args.taskName.trim()),
          POU_NAME: pyRaw(args.pouName.trim()),
          INSERT_INDEX: args.insertIndex === undefined ? '' : String(args.insertIndex),
        },
        ['ensure_project_open', 'select_application']
      );
      return handleResult(res, `POU '${args.pouName}' 已加入任务 '${args.taskName}' 的调用列表并保存。`);
    }
  );

  addTool(
    'list_libraries',
    '列出工程引用的库（名称、版本、厂商、解析状态、占位符与否等）。',
    { projectFilePath: z.string().describe(PROJECT_PATH_DESC) },
    async (args: { projectFilePath: string }) => {
      const res = await runProjectScript('list_project_libraries', args, {}, ['ensure_project_open']);
      return handleRawResult(res);
    }
  );

  addTool(
    'add_library',
    '向工程添加库引用（优先按库仓库解析为受管引用，避免占位符引用失效）。可选 direct（直接添加安装库）、force（允许重复版本）、allowUnresolved（允许未解析的库名）。',
    {
      projectFilePath: z.string().describe(PROJECT_PATH_DESC),
      applicationPath: z.string().optional().describe(APP_PATH_DESC),
      libraryName: z.string().describe('库名称/显示名，例如 "Standard"、"Util"、"SysTime" 等。'),
      direct: z.boolean().optional().describe('直接按名称添加（跳过受管引用解析），默认 false。'),
      force: z.boolean().optional().describe('允许重复添加同一个库，默认 false。'),
      allowUnresolved: z.boolean().optional().describe('当库在仓库中找不到时是否仍添加占位符引用，默认 false。'),
    },
    async (args: {
      projectFilePath: string;
      applicationPath?: string;
      libraryName: string;
      direct?: boolean;
      force?: boolean;
      allowUnresolved?: boolean;
    }) => {
      const res = await runProjectScript(
        'add_library',
        args,
        {
          LIBRARY_NAME: pyRaw(args.libraryName.trim()),
          USE_DIRECT: args.direct ? '1' : '0',
          FORCE_DUP: args.force ? '1' : '0',
          ALLOW_UNRESOLVED: args.allowUnresolved ? '1' : '0',
        },
        ['ensure_project_open', 'select_application'],
        180_000
      );
      return handleResult(res, `库 '${args.libraryName}' 已添加并保存。`);
    }
  );

  addTool(
    'list_device_repository',
    '列出本机设备仓库中已安装的设备描述（可按名称/厂商/设备类型过滤）。新增/更换设备类型前用它确认准确的设备名称，例如 CODESYS Control Win V3 x64、Simulation Device、SE 系列等。',
    {
      nameContains: z.string().optional().describe('设备名包含的关键字（不区分大小写）。'),
      vendorContains: z.string().optional().describe('厂商名包含的关键字（不区分大小写）。'),
      deviceType: z.number().int().optional().describe('可选：按设备类型编号过滤（如 4096 = PLC 设备）。'),
      limit: z.number().int().min(1).max(2000).optional().describe('最多返回多少条，默认 100。'),
    },
    async (args: { nameContains?: string; vendorContains?: string; deviceType?: number; limit?: number }) => {
      const script = scriptManager.prepareScript('list_device_repository', {
        NAME_PY: pyOptStr(args.nameContains),
        VENDOR_PY: pyOptStr(args.vendorContains),
        DEVICE_TYPE: args.deviceType === undefined ? 'None' : String(args.deviceType),
        LIMIT: String(args.limit ?? 100),
      });
      const res = await executor.executeScript(script, 120_000);
      return handleRawResult(res);
    }
  );

  addTool(
    'set_simulation_mode',
    "读取或设置设备的仿真模式（在 MetaFacture 内置仿真器中运行，无需真实 PLC）。enabled 省略时只查询当前状态；传入 true/false 则修改并保存工程（要求工程当前没有其他未保存修改）。",
    {
      projectFilePath: z.string().describe(PROJECT_PATH_DESC),
      devicePath: z.string().optional().describe("设备对象路径，例如 'Device' 或 'Master'；省略 = 活动应用所在设备或第一个设备。"),
      enabled: z.boolean().optional().describe('true = 打开仿真，false = 关闭仿真，省略 = 只查询。'),
    },
    async (args: { projectFilePath: string; devicePath?: string; enabled?: boolean }) => {
      const res = await runProjectScript(
        'set_simulation_mode',
        args,
        {
          DEVICE_PATH_PY: pyLiteral(args.devicePath ? sanitizePouPath(args.devicePath) : ''),
          ENABLE: pyOptBool(args.enabled),
        },
        ['ensure_project_open', 'find_object_by_path', 'find_device_object']
      );
      return handleResult(res, `仿真模式设置完成: ${args.projectFilePath}`, true);
    }
  );

  // ═══════════════════════════════════════════════════════════════════════════
  //  5) 在线 / 运行时
  // ═══════════════════════════════════════════════════════════════════════════

  const onlineShape = (
    extra: Record<string, z.ZodTypeAny> = {},
    withCredentials = false
  ): Record<string, z.ZodTypeAny> => ({
    projectFilePath: z.string().describe(PROJECT_PATH_DESC),
    applicationPath: z.string().optional().describe(APP_PATH_DESC),
    ...(withCredentials
      ? {
          deviceUser: z.string().optional().describe('可选：PLC 设备登录用户名（避免弹出设备登录对话框）。同一会话内会按工程记住并复用。'),
          devicePassword: z.string().optional().describe('可选：PLC 设备登录密码。'),
        }
      : {}),
    ...extra,
  });

  const onlineParams = (args: {
    deviceUser?: string;
    devicePassword?: string;
    loginWaitSeconds?: number;
  }): Record<string, string> => ({
    LOGIN_WAIT_SECONDS: String(Math.max(1, Math.min(300, args.loginWaitSeconds ?? 20))),
  });

  addTool(
    'connect_to_device',
    '登录到 PLC 设备（login，优先尝试在线修改/无下载方式，避免不必要地改变运行中的程序）。可带 deviceUser/devicePassword 避免弹出设备用户登录对话框；密码只保存在本会话内存中。',
    onlineShape(
      {
        loginWaitSeconds: z.number().int().min(1).max(300).optional().describe('登录后等待应用状态稳定的最长秒数，默认 20。'),
      },
      true
    ),
    async (args: {
      projectFilePath: string;
      applicationPath?: string;
      deviceUser?: string;
      devicePassword?: string;
      loginWaitSeconds?: number;
    }) => {
      rememberDeviceCredentials(args.deviceUser, args.devicePassword, resolvePath(args.projectFilePath, workspaceDir));
      const res = await runProjectScript('connect_to_device', args, onlineParams(args), ONLINE_HELPERS, 300_000);
      return handleResult(res, `已连接到设备: ${args.projectFilePath}`, true);
    }
  );

  addTool(
    'disconnect_from_device',
    '从 PLC 设备注销登录（logout），不删除设备上的应用。',
    onlineShape(),
    async (args: { projectFilePath: string; applicationPath?: string }) => {
      const res = await runProjectScript('disconnect_from_device', args, {}, ONLINE_HELPERS, 120_000);
      return handleResult(res, `已断开与设备的连接: ${args.projectFilePath}`);
    }
  );

  addTool(
    'download_to_device',
    '编译并把应用下载到 PLC 设备（download / 完整下载）。可带 deviceUser/devicePassword。注意：这会停止设备上正在运行的应用并替换它。',
    onlineShape(
      {
        loginWaitSeconds: z.number().int().min(1).max(300).optional().describe('登录后等待应用状态稳定的最长秒数，默认 20。'),
      },
      true
    ),
    async (args: {
      projectFilePath: string;
      applicationPath?: string;
      deviceUser?: string;
      devicePassword?: string;
      loginWaitSeconds?: number;
    }) => {
      rememberDeviceCredentials(args.deviceUser, args.devicePassword, resolvePath(args.projectFilePath, workspaceDir));
      const res = await runProjectScript('download_to_device', args, onlineParams(args), ONLINE_HELPERS, 600_000);
      return handleResult(res, `应用已下载到设备: ${args.projectFilePath}`, true);
    }
  );

  addTool(
    'start_stop_application',
    "启动或停止设备上的应用（start / stop）。应用已经在目标状态时直接报告成功。",
    onlineShape({
      action: z.enum(['start', 'stop']).describe("'start' = 启动应用，'stop' = 停止应用。"),
    }),
    async (args: { projectFilePath: string; applicationPath?: string; action: 'start' | 'stop' }) => {
      const res = await runProjectScript(
        'start_stop_application',
        args,
        { APP_ACTION: args.action },
        ONLINE_HELPERS,
        180_000
      );
      return handleResult(res, `应用 ${args.action} 操作完成。`, true);
    }
  );

  addTool(
    'get_application_state',
    '读取当前应用在设备上的状态（run / stop / connected 等）以及是否已登录。',
    onlineShape(),
    async (args: { projectFilePath: string; applicationPath?: string }) => {
      const res = await runProjectScript('get_application_state', args, {}, ONLINE_HELPERS);
      return handleRawResult(res);
    }
  );

  addTool(
    'reset_application',
    "复位设备上的应用：'warm'（温复位）、'cold'（冷复位）或 'origin'（恢复原始状态/删除应用）。",
    onlineShape({
      level: z.enum(['warm', 'cold', 'origin']).describe('复位级别：warm / cold / origin。'),
    }),
    async (args: { projectFilePath: string; applicationPath?: string; level: 'warm' | 'cold' | 'origin' }) => {
      const res = await runProjectScript(
        'reset_application',
        args,
        { RESET_LEVEL: args.level },
        ONLINE_HELPERS,
        180_000
      );
      return handleResult(res, `应用已执行 ${args.level} 复位。`, true);
    }
  );

  addTool(
    'read_variable',
    "读取在线应用中单个变量的值（支持 'Application.PLC_PRG.iCount'、'GVL_Main.bFlag' 或 'PLC_PRG.iCount' 等表达式）。需要已连接/登录，本工具会自动登录。",
    onlineShape({
      expression: z.string().describe("变量表达式，例如 'Application.PLC_PRG.iCount'。"),
    }),
    async (args: { projectFilePath: string; applicationPath?: string; expression: string }) => {
      const res = await runProjectScript(
        'read_variable',
        args,
        { VARIABLE_PATH: pyRaw(args.expression) },
        ONLINE_HELPERS
      );
      return handleRawResult(res);
    }
  );

  addTool(
    'read_variables',
    '批量读取多个在线变量的值（一次 read_values 调用；失败时逐个回退）。',
    onlineShape({
      expressions: z.array(z.string()).min(1).describe('变量表达式列表。'),
    }),
    async (args: { projectFilePath: string; applicationPath?: string; expressions: string[] }) => {
      const res = await runProjectScript(
        'read_variables',
        args,
        { EXPRESSIONS_PY: pyStrList(args.expressions) },
        ONLINE_HELPERS
      );
      return handleRawResult(res);
    }
  );

  addTool(
    'write_variable',
    '向在线变量写入单个值（优先使用 set_prepared_value + write_prepared_values，自动适配不同版本的 API）。',
    onlineShape({
      expression: z.string().describe('变量表达式。'),
      value: z.string().describe("要写入的值（字符串形式，例如 'TRUE'、'123'、'12.5'、'T#5s'）。"),
    }),
    async (args: { projectFilePath: string; applicationPath?: string; expression: string; value: string }) => {
      const res = await runProjectScript(
        'write_variable',
        args,
        { VARIABLE_PATH: pyRaw(args.expression), VARIABLE_VALUE: pyRaw(args.value) },
        ONLINE_HELPERS
      );
      return handleResult(res, `已写入 ${args.expression} = ${args.value}`, true);
    }
  );

  addTool(
    'write_variables',
    '批量写入多个在线变量（prepare 全部后一次 commit，使所有值落在同一个周期）。',
    onlineShape({
      assignments: z
        .array(z.object({ expression: z.string(), value: z.string() }))
        .min(1)
        .describe('赋值列表：[{ expression, value }]。'),
    }),
    async (args: {
      projectFilePath: string;
      applicationPath?: string;
      assignments: Array<{ expression: string; value: string }>;
    }) => {
      const res = await runProjectScript(
        'write_variables',
        args,
        { ASSIGNMENTS_PY: pyAssignments(args.assignments) },
        ONLINE_HELPERS
      );
      return handleResult(res, `已批量写入 ${args.assignments.length} 个变量。`, true);
    }
  );

  addTool(
    'force_variables',
    '强制（force）在线变量的值：把值固定住，不受程序逻辑改写，直到取消强制。',
    onlineShape({
      assignments: z
        .array(z.object({ expression: z.string(), value: z.string() }))
        .min(1)
        .describe('要强制赋值的列表：[{ expression, value }]。'),
    }),
    async (args: {
      projectFilePath: string;
      applicationPath?: string;
      assignments: Array<{ expression: string; value: string }>;
    }) => {
      const res = await runProjectScript(
        'force_variables',
        args,
        { ASSIGNMENTS_PY: pyAssignments(args.assignments) },
        ONLINE_HELPERS
      );
      return handleResult(res, `已强制 ${args.assignments.length} 个变量。`, true);
    }
  );

  addTool(
    'unforce_variables',
    '取消强制（unforce）：可传入表达式列表逐个取消，省略 expressions 则取消该应用上所有强制值。',
    onlineShape({
      expressions: z.array(z.string()).optional().describe('要取消强制的变量表达式列表；省略或空数组 = 全部取消。'),
      restore: z.boolean().optional().describe('取消强制时是否恢复变量原值（set_unforce_value 的 restore 参数），默认 false。'),
    }),
    async (args: { projectFilePath: string; applicationPath?: string; expressions?: string[]; restore?: boolean }) => {
      const res = await runProjectScript(
        'unforce_variables',
        args,
        {
          EXPRESSIONS_PY: pyStrList(args.expressions ?? []),
          RESTORE: pyBool(args.restore ?? false),
        },
        ONLINE_HELPERS
      );
      return handleResult(res, '取消强制操作完成。', true);
    }
  );

  addTool(
    'list_forced_variables',
    '列出当前应用中已被强制（forced）和已准备（prepared）的变量表达式。',
    onlineShape(),
    async (args: { projectFilePath: string; applicationPath?: string }) => {
      const res = await runProjectScript('list_forced_variables', args, {}, ONLINE_HELPERS);
      return handleRawResult(res);
    }
  );

  addTool(
    'monitor_variables',
    '在一段时间窗口内周期采样多个在线变量，返回每个变量的首值/末值/最小/最大/变化次数（可选返回原始采样序列）。适合观察状态机、定时器、计数器的变化过程。',
    onlineShape({
      expressions: z.array(z.string()).min(1).describe('要监视的变量表达式列表。'),
      durationMs: z.number().int().min(100).max(600_000).optional().describe('采样总时长（毫秒），默认 3000，最大 600000。'),
      intervalMs: z.number().int().min(20).max(60_000).optional().describe('采样间隔（毫秒），默认 200。'),
      includeSamples: z.boolean().optional().describe('是否在结果中包含每个变量的原始采样序列，默认 false。'),
    }),
    async (args: {
      projectFilePath: string;
      applicationPath?: string;
      expressions: string[];
      durationMs?: number;
      intervalMs?: number;
      includeSamples?: boolean;
    }) => {
      const res = await runProjectScript(
        'monitor_variables',
        args,
        {
          EXPRESSIONS_PY: pyStrList(args.expressions),
          DURATION_MS: String(args.durationMs ?? 3000),
          INTERVAL_MS: String(args.intervalMs ?? 200),
          INCLUDE_SAMPLES: pyBool(args.includeSamples === true),
        },
        ONLINE_HELPERS,
        Math.max(30_000, (args.durationMs ?? 3000) + 60_000)
      );
      return handleRawResult(res);
    }
  );

  // ═══════════════════════════════════════════════════════════════════════════
  //  版本信息 / 更新记录
  // ═══════════════════════════════════════════════════════════════════════════

  addTool(
    'get_version_info',
    '获取 MetaFacture MCP 当前版本号、发布日期、四段版本号规则，以及最近几次版本的更新记录（每个版本新增/调整/修复了哪些工具及原因）。不连接 MetaFacture 也可用。',
    {},
    async () => textResponse(getVersionInfoText())
  );

  // ═══════════════════════════════════════════════════════════════════════════
  //  6) MCP 资源
  // ═══════════════════════════════════════════════════════════════════════════

  server.resource(
    'version',
    'metafacture://version',
    {
      description: 'MetaFacture MCP 版本信息与更新记录：当前版本号、发布日期、四段版本号规则，以及各版本新增/调整/修复的工具清单。',
      mimeType: 'text/markdown',
    },
    async (uri) => ({
      contents: [{ uri: uri.href, mimeType: 'text/markdown', text: getChangelogMarkdown() }],
    })
  );

  server.resource(
    'st-style-guide',
    'metafacture://st-style-guide',
    {
      description: 'ST（结构化文本）代码风格指南：中文注释、匈牙利命名、FB 私有变量 _ 前缀、fb 实例前缀、PackML 17 状态等。',
      mimeType: 'text/markdown',
    },
    async (uri) => ({
      contents: [{ uri: uri.href, mimeType: 'text/markdown', text: ST_STYLE_GUIDE }],
    })
  );

  server.resource(
    'apple-design-guide',
    'metafacture://apple-design-guide',
    {
      description: 'Apple Design（HIG）风格 HMI 设计规范：浅灰画布、白色卡片、单一强调色、44px 控件、字体层级、状态色与 Lamp/Flat 样式要求。通过 MCP 生成 Visu 页面时默认遵循。',
      mimeType: 'text/markdown',
    },
    async (uri) => ({
      contents: [{ uri: uri.href, mimeType: 'text/markdown', text: APPLE_DESIGN_GUIDE }],
    })
  );

  server.resource(
    'pitfalls',
    'metafacture://pitfalls',
    {
      description: 'MetaFacture MCP 踩坑与避坑指南：.mtproj 打开/MT.ZIP、Visu 离线编辑、Flat 样式标量颜色与字体 unlink、button 的 Element-Control-Color 底色、line 绝对坐标、按钮 Tap/Toggle 必须写 ConfiguredComplexInputs、中文 caption、Library PlaceholderRedirectionTable、多 Application、Lamp 样式、image-switcher 路径、多页面 change_screen 必须用原生 button 导航（不要用 label 覆盖）、projectFilePath 传错导致 watcher 卡死、提权与窗口操作。',
      mimeType: 'text/markdown',
    },
    async (uri) => ({
      contents: [{ uri: uri.href, mimeType: 'text/markdown', text: PITFALLS_GUIDE }],
    })
  );

  server.resource(
    'user-guide',
    'metafacture://user-guide',
    {
      description: 'MetaFacture MCP 的连接方式、推荐工作流与注意事项。',
      mimeType: 'text/markdown',
    },
    async (uri) => ({
      contents: [{ uri: uri.href, mimeType: 'text/markdown', text: USER_GUIDE }],
    })
  );

  // 供测试检查
  (server as any).__metafactureRuntime = { launcher, executor, scriptManager, config };

  return { server, launcher, executor };
}

/** 以 stdio 方式运行 MCP server。 */
export async function runStdioServer(config: ServerConfig): Promise<void> {
  const { server, launcher } = createMcpServer(config);
  const transport = new StdioServerTransport();

  let closing = false;
  const cleanup = async (): Promise<void> => {
    if (closing) return;
    closing = true;
    try {
      await launcher?.dispose(config.keepAlive);
    } catch (err) {
      serverLog.warn(`退出清理失败: ${(err as Error).message}`);
    }
  };

  process.on('SIGINT', () => {
    void cleanup().finally(() => process.exit(0));
  });
  process.on('SIGTERM', () => {
    void cleanup().finally(() => process.exit(0));
  });
  // stdin 关闭 = 客户端断开（正常退出路径）
  process.stdin.on('end', () => {
    void cleanup().finally(() => process.exit(0));
  });

  await server.connect(transport);
  serverLog.info(
    `metafacture-mcp ${config.serverVersion} 已启动（stdio）。安装：${config.exePath}；profile：${config.profileName}；mode：${config.mode}`
  );
}