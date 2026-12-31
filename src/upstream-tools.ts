/**
 * 由上游 Codesys-MCP-Master（MIT，phobicdotno/Codesys-MCP-Master v0.19.0）的
 * server.ts 工具注册块自动转换而来的工具集合。
 *
 * 生成方式：_upstream/gen.cjs 把上游 `s.tool('name', desc, shape, handler)` 改写为
 * 本仓库的 `addTool('name', desc, shape, handler)`；上游依赖的少量辅助函数在本文件
 * 的“兼容层”中复刻（路径解析、Python 字面量、结果格式化、标记提取等）。
 * 声明式常量与 handler 主体保持上游原文，便于后续对照上游升级。
 */

import * as path from 'path';
import * as fs from 'fs';
import * as os from 'os';
import * as crypto from 'crypto';
import { execSync } from 'child_process';
import { z } from 'zod';
import { ScriptManager, pyLiteral, rememberDeviceCredentials, rememberedDeviceUser, rememberedDevicePassword } from './script-manager';
import { ScriptExecutor } from './types';
import { IpcResult } from './types';

const RESERVED_IEC_IDENTIFIERS = new Set([
  's', 't', 'd', 'm', 'h', 'ms', 'us', 'ns',
  'S', 'R',
]);

const RESERVED_IEC_KEYWORDS = new Set([
  // Control flow
  'IF', 'THEN', 'ELSE', 'ELSIF', 'END_IF',
  'CASE', 'OF', 'END_CASE',
  'FOR', 'TO', 'BY', 'DO', 'END_FOR',
  'WHILE', 'END_WHILE',
  'REPEAT', 'UNTIL', 'END_REPEAT',
  'RETURN', 'EXIT', 'CONTINUE', 'JMP',
  // Boolean / arithmetic operator keywords
  'AND', 'OR', 'XOR', 'NOT', 'MOD', 'AND_THEN', 'OR_ELSE',
  // POU / scope structure
  'PROGRAM', 'END_PROGRAM',
  'FUNCTION', 'END_FUNCTION',
  'FUNCTION_BLOCK', 'END_FUNCTION_BLOCK',
  'METHOD', 'END_METHOD',
  'PROPERTY', 'END_PROPERTY',
  'INTERFACE', 'END_INTERFACE',
  'ACTION', 'END_ACTION',
  'STRUCT', 'END_STRUCT',
  'TYPE', 'END_TYPE',
  'UNION', 'END_UNION',
  'VAR', 'VAR_INPUT', 'VAR_OUTPUT', 'VAR_IN_OUT', 'VAR_GLOBAL',
  'VAR_TEMP', 'VAR_STAT', 'VAR_EXTERNAL', 'VAR_ACCESS', 'VAR_CONFIG',
  'END_VAR',
  'CONSTANT', 'RETAIN', 'PERSISTENT', 'AT',
  'READ_ONLY', 'READ_WRITE',
  // Elementary / generic types
  'BOOL', 'BIT', 'BYTE', 'WORD', 'DWORD', 'LWORD',
  'SINT', 'INT', 'DINT', 'LINT', 'USINT', 'UINT', 'UDINT', 'ULINT',
  'REAL', 'LREAL', 'STRING', 'WSTRING',
  'TIME', 'LTIME', 'DATE', 'LDATE', 'TIME_OF_DAY', 'TOD', 'DATE_AND_TIME', 'DT',
  'ARRAY', 'POINTER', 'REFERENCE',
  'ANY', 'ANY_BIT', 'ANY_DATE', 'ANY_INT', 'ANY_NUM', 'ANY_REAL', 'ANY_STRING',
  // Literals / OOP
  'TRUE', 'FALSE',
  'EXTENDS', 'IMPLEMENTS', 'THIS', 'SUPER', 'ABSTRACT',
  'PUBLIC', 'PRIVATE', 'PROTECTED', 'INTERNAL',
  // CODESYS operators that are keywords in declarations/expressions
  'ADR', 'SIZEOF', 'BITADR', '__NEW', '__DELETE', '__TRY', '__CATCH', '__FINALLY', '__ENDTRY',
  // Instruction List mnemonics: tokens in every language, so `st : INT;`
  // fails with "Unexpected token 'st' found". S and R (set / reset) are
  // refused in any casing, like the rest.
  'LD', 'LDN', 'ST', 'STN', 'S', 'R', 'ANDN', 'ORN', 'XORN',
  'CAL', 'CALC', 'CALCN', 'RET', 'RETC', 'RETCN', 'JMPC', 'JMPCN',
  // More CODESYS words the compiler refuses as a name
  'PARAMS', 'INI', 'FINAL', 'FROM', 'VAR_INST', 'VAR_GENERIC', 'LTOD', 'LDT',
]);

const CODESYS_OPERATOR_KEYWORDS = new Set([
  // Arithmetic
  'ADD', 'SUB', 'MUL', 'DIV', 'MOVE', 'INDEXOF',
  // Math
  'SIN', 'COS', 'TAN', 'ASIN', 'ACOS', 'ATAN',
  'EXP', 'EXPT', 'LN', 'LOG', 'SQRT', 'ABS', 'TRUNC',
  // Bit shift
  'SHL', 'SHR', 'ROL', 'ROR',
  // Selection
  'SEL', 'MAX', 'MIN', 'LIMIT', 'MUX',
  // Comparison
  'GT', 'GE', 'EQ', 'NE', 'LE', 'LT',
]);

function reservedNameWarning(name: string, what: 'variable name' | 'enumeration member'): string | null {
  const upper = name.toUpperCase();
  if (RESERVED_IEC_KEYWORDS.has(upper)) {
    return `'${name}' is an IEC 61131-3 reserved keyword (keywords are case-insensitive: ` +
      `'by'/'By'/'BY' are all the FOR-loop step keyword) and cannot be a ${what}. ` +
      `Rename it (e.g. '${name}Val', or a Hungarian-style prefix like 'st'/'fb'/'b'/'n').`;
  }
  if (CODESYS_OPERATOR_KEYWORDS.has(upper)) {
    return `'${name}' collides with the CODESYS compiler operator '${upper}' ` +
      `(IEC identifiers are case-insensitive: 'sIn' IS the SIN operator, 'diV' IS DIV). ` +
      `Operators are compiler tokens and cannot be identifiers. ` +
      `Rename it (e.g. '${name}Val', 'sText' instead of 'sIn').`;
  }
  // The time-literal suffixes are refused as variable names only: the same
  // sweep compiled 't' and 'ms' as enumeration members.
  if (what === 'variable name' && RESERVED_IEC_IDENTIFIERS.has(name)) {
    return `Reserved IEC identifier '${name}' used as ${what}. ` +
      `Single-letter names like s/t/d/m/h/ms/us/ns are time-literal suffixes (T#5s, T#100ms); ` +
      `S/R conflict with SR/RS flip-flop semantics. ` +
      `Rename to a meaningful identifier (e.g. '${name}Inst', '${name}Sample', or use a Hungarian-style prefix like 'st'/'fb'/'b'/'n').`;
  }
  return null;
}

function blankNonCode(code: string): string {
  return code.replace(/\(\*[\s\S]*?\*\)|\/\/[^\n]*|\{[^}]*\}|'(?:\$.|[^'$])*'|"(?:\$.|[^"$])*"/g,
    (m) => m.replace(/[^\n]/g, ' '));
}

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
        // The member name is what stands before an optional `:= value`.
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

export function findReservedIecIdentifiers(declarationCode: string | undefined): string[] {
  if (!declarationCode) return [];
  const warnings: string[] = [];
  const seen = new Set<string>();
  const check = (name: string, what: 'variable name' | 'enumeration member') => {
    if (!name || seen.has(name)) return;
    const warning = reservedNameWarning(name, what);
    if (warning) {
      seen.add(name);
      warnings.push(warning);
    }
  };
  // Match declaration lines `<name>[, <name>...] [AT %XX] : <type>` and check
  // EVERY comma-separated name, not just the first/last one.
  const pattern = /^\s*((?:[A-Za-z_][A-Za-z0-9_]*\s*,\s*)*[A-Za-z_][A-Za-z0-9_]*)\s*(?:AT\s+%[\w.]+\s*)?:\s*[A-Za-z_]/gim;
  // Comments are blanked first: a comment line such as `   r : reset input`
  // is not a declaration.
  const code = blankNonCode(declarationCode);
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(code)) !== null) {
    for (const rawName of match[1].split(',')) check(rawName.trim(), 'variable name');
  }
  // Enumeration members have no `: <type>` and were not looked at until
  // 2026-12-03: `TYPE e : (Operator, Method);` reached the project and failed
  // at the first use with "'Method' is no component of 'e'".
  for (const name of enumMemberNames(declarationCode)) check(name, 'enumeration member');
  return warnings;
}

export function findReservedIecIdentifiersInOps(part: string | undefined, operations: Array<{ op: string; text?: string }>): string[] {
  if (part !== 'declaration') return [];
  const found: string[] = [];
  for (const o of operations) {
    if (o.op !== 'insert' && o.op !== 'replace') continue;
    for (const w of findReservedIecIdentifiers(o.text)) if (!found.includes(w)) found.push(w);
  }
  return found;
}

type ToolResp = { content: Array<{ type: 'text'; text: string }>; isError: boolean };

// ─────────────────────────────────────────────────────────────────────────────
// 兼容层（等价于上游 server.ts 中的模块级 helper）
// ─────────────────────────────────────────────────────────────────────────────

function resolvePath(filePath: string, workspaceDir: string): string {
  const cleaned = String(filePath ?? '').trim().replace(/^"+|"+$/g, '');
  return path.normalize(path.isAbsolute(cleaned) ? cleaned : path.join(workspaceDir, cleaned));
}

function sanitizePouPath(pouPath: string): string {
  return pouPath.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
}

/** 与上游 pyStringLiteral 等价：Python 双引号字符串字面量。 */
const pyStringLiteral = (s: string): string => pyLiteral(s);

function pyBool(b: boolean): string {
  return b ? 'True' : 'False';
}

function pyOptBool(b: boolean | undefined): string {
  return b === undefined ? 'None' : pyBool(b);
}

function pyOptString(s: string | undefined): string {
  return s === undefined ? 'None' : pyStringLiteral(s);
}

interface TextLineOp {
  op: 'insert' | 'replace' | 'delete';
  line: number;
  count?: number;
  text?: string;
  expect?: string;
}

function pyTextLineOps(ops: TextLineOp[]): string {
  const items = ops.map((o) => {
    const parts = [`'op': ${pyStringLiteral(o.op)}`, `'line': ${Math.trunc(o.line)}`];
    if (o.count !== undefined) parts.push(`'count': ${Math.trunc(o.count)}`);
    if (o.text !== undefined) parts.push(`'text': ${pyStringLiteral(o.text)}`);
    if (o.expect !== undefined) parts.push(`'expect': ${pyStringLiteral(o.expect)}`);
    return `{${parts.join(', ')}}`;
  });
  return `[${items.join(', ')}]`;
}

interface RedundancySettingsArgs {
  plc1LinkIp?: string;
  plc2LinkIp?: string;
  linkPort?: number;
  useSecondLink?: boolean;
  plc1SecondLinkIp?: string;
  plc2SecondLinkIp?: string;
  secondLinkPort?: number;
  taskName?: string;
  timeoutMs?: number;
  syncTimeoutMs?: number;
  bootUpWaitTimeMs?: number;
  autoSync?: boolean;
  dataSyncAlways?: boolean;
  debugMessages?: boolean;
  syncTimeTrace?: boolean;
}

function buildRedundancySettings(args: RedundancySettingsArgs): Record<string, string | number | boolean> {
  const map: Array<[keyof RedundancySettingsArgs, string]> = [
    ['plc1LinkIp', 'IpAddressPlc1FirstLink'],
    ['plc2LinkIp', 'IpAddressPlc2FirstLink'],
    ['linkPort', 'PortFirstLink'],
    ['useSecondLink', 'UseSecondLink'],
    ['plc1SecondLinkIp', 'IpAddressPlc1SecondLink'],
    ['plc2SecondLinkIp', 'IpAddressPlc2SecondLink'],
    ['secondLinkPort', 'PortSecondLink'],
    ['taskName', 'RedundancyTaskName'],
    ['timeoutMs', 'StandbyWaitTime'],
    ['syncTimeoutMs', 'SyncWaitTime'],
    ['bootUpWaitTimeMs', 'BootUpWaitTime'],
    ['autoSync', 'AutoSyncEnabled'],
    ['dataSyncAlways', 'DataSyncAlways'],
    ['debugMessages', 'DebugMessages'],
    ['syncTimeTrace', 'EnableSyncTimeTrace'],
  ];
  const out: Record<string, string | number | boolean> = {};
  for (const [arg, prop] of map) {
    const v = args[arg];
    if (v !== undefined) out[prop] = v;
  }
  return out;
}

const APP_PATH_DESC =
  "Multi-device projects only: which application to act on, given as the full path ('Master/Plc Logic/Application'), " +
  "the device name ('Master'), or a unique application name. It becomes the project's active application before the tool runs. " +
  'Omit for single-device projects or to use the current active application. See list_applications.';

const PROJECT_LOAD_TIMEOUT_MS = 180_000;

function appPathLiteral(applicationPath: string | undefined): string {
  return pyStringLiteral((applicationPath ?? '').trim());
}

function uncPathError(resolvedPath: string, label = 'project file'): string | null {
  const s = (resolvedPath || '').replace(/\//g, '\\');
  let unc = false;
  if (/^\\\\[?.]\\UNC\\/i.test(s)) unc = true;
  else if (/^\\\\[?.]\\[a-zA-Z]:/.test(s)) unc = false;
  else if (/^\\\\[^\\?.]/.test(s)) unc = true;
  if (!unc) return null;
  return (
    `UNC network path not supported for the ${label}: '${resolvedPath}'.\n` +
    `CODESYS cannot reliably open or save projects from UNC paths (\\\\server\\share\\...). ` +
    `Map the share to a drive letter and use that instead ` +
    `(e.g. \`net use Z: \\\\server\\share\` then 'Z:\\...\\MyPLC.project'), ` +
    `or copy the project to a local drive (e.g. C:\\).`
  );
}

/** 与上游 formatToolResponse 等价的最小实现。 */
function formatToolResponse(result: IpcResult, successMessage: string): ToolResp {
  const success = result.success && result.output.includes('SCRIPT_SUCCESS');
  return {
    content: [
      {
        type: 'text' as const,
        text: success
          ? successMessage
          : `Operation failed. Output:\n${result.output}${result.error ? '\nError: ' + result.error : ''}`,
      },
    ],
    isError: !success,
  };
}

export interface UpstreamToolEnv {
  addTool: (
    name: string,
    description: string,
    shape: Record<string, z.ZodTypeAny>,
    handler: (args: any) => Promise<ToolResp>
  ) => void;
  scriptManager: ScriptManager;
  executor: ScriptExecutor;
  workspaceDir: string;
  config: { profileName: string };
}

/**
 * 注册来自上游 Codesys-MCP-Master 的工具（当前仓库原本没有的那些）。
 */
export function registerUpstreamTools(env: UpstreamToolEnv): void {
  const { addTool, scriptManager, executor, workspaceDir, config } = env;

  const cur = () => ({ spec: { profileName: config.profileName } });

  // 本仓库没有“版本钉”机制，直接放行。
  const enforceVersionPin = (
    _projectFilePath: string,
    _opts: Record<string, any>
  ): { error: ToolResp | null; warning: string } => ({ error: null, warning: '' });

  const parseIpAddress = (addr: string, defaultPort = 11740): { host: string; port: number } | null => {
    const m = /^\s*(\d{1,3}(?:\.\d{1,3}){3}|localhost)(?::(\d{1,5}))?\s*$/i.exec(addr ?? '');
    if (!m) return null;
    const port = m[2] ? Number(m[2]) : defaultPort;
    if (port < 1 || port > 65535) return null;
    return { host: m[1], port };
  };

  // 上游把扫描到的 IP 记到本机文件以便重绑；本仓库不做持久化。
  const rememberIpBinding = (_projectPath: string, _address: string): void => {};

  const extractMarkerText = (output: string, startMarker: string, endMarker: string): string => {
    const startIdx = output.indexOf(startMarker);
    const endIdx = output.indexOf(endMarker);
    return startIdx >= 0 && endIdx > startIdx
      ? output.substring(startIdx + startMarker.length, endIdx).trim()
      : output.trim();
  };

  const extractMarkerJson = (output: string, startMarker: string, endMarker: string): string => {
    const startIdx = output.indexOf(startMarker);
    const endIdx = output.indexOf(endMarker);
    if (startIdx === -1 || endIdx === -1 || startIdx >= endIdx) return output.trim();
    const raw = output.substring(startIdx + startMarker.length, endIdx).trim();
    try {
      return JSON.stringify(JSON.parse(raw), null, 2);
    } catch {
      return raw;
    }
  };

  const pyTriple = (s: string): string =>
    s.replace(/\\/g, '\\\\').replace(/"""/g, '\\"\\"\\"').replace(/"$/, '\\"');

  const markerResponse = (result: IpcResult, start: string, end: string, fallback: string): ToolResp => {
    const success = result.success && result.output.includes('SCRIPT_SUCCESS');
    if (!success) return formatToolResponse(result, '');
    const body = extractMarkerText(result.output, start, end);
    return { content: [{ type: 'text' as const, text: body || fallback }], isError: false };
  };

  // 修改类工具的成功/失败格式化（上游此处还会触发 auto-mirror，本仓库不做镜像）。
  const formatModifyingResponse = async (
    result: IpcResult,
    successMessage: string,
    _projectFilePath: string,
    _mirrorCtx: any
  ): Promise<ToolResp> => formatToolResponse(result, successMessage);

  const mirrorCtx: any = undefined;

  const maybeFlushEditorViews = async (): Promise<string> => '';
  const withProbeNote = <T>(r: T, _probe: any): T => r;
  const withLoginHint = (text: string): string => text;

  // 上游在编辑类工具后会自动编译；本仓库交给用户显式调用 compile_project。
  const withAutoCompile = async (initial: ToolResp, _escaped: string, _projectFilePath: string): Promise<ToolResp> =>
    initial;

    const ONLINE_HELPERS = ['ensure_project_open', 'select_application', 'ensure_online_connection'];
  const DEVICE_HELPERS = ['ensure_project_open', 'find_object_by_path', 'find_device_object'];

  const SYMCONF_HELPERS = ['ensure_project_open', 'select_application', 'find_symbol_config_object'];

  const TEXT_PART = z.enum(['declaration', 'implementation']);
  const PLC_SETTINGS_HELPERS = ['ensure_project_open', 'find_object_by_path', 'find_device_object'];

  const plcSettingsParams = (escaped: string, devicePath: string | undefined) => ({
      PROJECT_FILE_PATH: escaped,
      DEVICE_PATH: devicePath ? sanitizePouPath(devicePath) : '',
    });

  const buildPropParams = (escaped: string, objectPath: string) => ({
      PROJECT_FILE_PATH: escaped,
      OBJECT_PATH: sanitizePouPath(objectPath),
    });

  const devDescParams = (action: string, o: { filePath?: string; deviceType?: number; deviceId?: string; deviceVersion?: string; repositorySource?: string }) => ({
      ACTION: action,
      FILE_PATH: o.filePath ? resolvePath(o.filePath, workspaceDir) : '',
      DEVICE_TYPE: String(Math.trunc(o.deviceType ?? 0)),
      DEVICE_ID: (o.deviceId ?? '').replace(/["\\\r\n]/g, ''),
      DEVICE_VERSION: (o.deviceVersion ?? '').replace(/["\\\r\n]/g, ''),
      SOURCE_NAME: (o.repositorySource ?? '').replace(/["\\\r\n]/g, ''),
    });

  const libRefParams = (escaped: string, mode: string) => ({
      PROJECT_FILE_PATH: escaped, MODE: mode, LIB_NAME: '', PARAM_NAME: '', PARAM_VALUE: 'None',
      QUALIFIED_ONLY: 'None', OPTIONAL: 'None', NAMESPACE: 'None', HIDE_WHEN_DEPENDENCY: 'None', PUBLISH_SYMBOLS: 'None',
    });

  const createIecObject = async (
      kind: 'persistentvars' | 'interface' | 'action',
      a: { projectFilePath: string; name: string; parentPath?: string; baseInterfaces?: string; declarationCode?: string; implementationCode?: string }
    ) => {
      const reserved = findReservedIecIdentifiers(a.declarationCode);
      if (reserved.length > 0) {
        return { content: [{ type: 'text' as const, text: `Refused: declarationCode contains IEC reserved identifier(s). Nothing created.\n\n  - ${reserved.join('\n  - ')}` }], isError: true };
      }
      const escaped = resolvePath(a.projectFilePath, workspaceDir);
      const pin = enforceVersionPin(escaped, { saves: true, profileName: cur().spec.profileName });
      if (pin.error) return pin.error;
      const script = scriptManager.prepareScriptWithHelpers(
        'create_iec_object',
        {
          PROJECT_FILE_PATH: escaped,
          KIND: kind,
          PARENT_PATH: a.parentPath ? sanitizePouPath(a.parentPath) : '',
          NAME: a.name.trim().replace(/["\\\r\n]/g, ''),
          BASE_INTERFACES: (a.baseInterfaces ?? '').replace(/["\\\r\n]/g, ''),
          SET_DECLARATION: pyBool(a.declarationCode !== undefined),
          SET_IMPLEMENTATION: pyBool(a.implementationCode !== undefined),
          // Last: caller code must not be scanned for later placeholders.
          DECLARATION_CONTENT: pyTriple(a.declarationCode ?? ''),
          IMPLEMENTATION_CONTENT: pyTriple(a.implementationCode ?? ''),
        },
        ['ensure_project_open', 'find_object_by_path']
      );
      const flushNote = await maybeFlushEditorViews();
      const result = await executor.executeScript(script);
      const label = kind === 'persistentvars' ? 'Persistent Vars' : kind === 'interface' ? 'Interface' : 'Action';
      return await formatModifyingResponse(result, `${pin.warning}${flushNote}${label} '${a.name}' created under ${a.parentPath || 'the active application'}. Project saved.`, escaped, mirrorCtx);
    };

  const CONTENT_FEATURE_FLAG_VALUES: Record<string, number> = {
      None: 0,
      SupportOPCUA: 1,
      IncludeComments: 2,
      IncludeAttributes: 4,
      IncludeTypeNodeAttributes: 8,
      IncludeExecutables: 16,
      UseEmptyNamespaceByDefault: 32,
      XmlIncludeNodeFlags: 1 << 16,
      XmlIncludeComments: 2 << 16,
      XmlIncludeAttributes: 4 << 16,
      XmlIncludeTypeNodeAttributes: 8 << 16,
      XmlIncludeExecutables: 16 << 16,
    };

  function combineContentFeatureFlags(names: string[] | undefined): number | null {
      if (!names || names.length === 0) return null;
      let bits = 0;
      for (const n of names) {
        const trimmed = n.trim();
        if (!(trimmed in CONTENT_FEATURE_FLAG_VALUES)) {
          throw new Error(
            `Unknown contentFeatureFlag '${trimmed}'. Allowed: ${Object.keys(CONTENT_FEATURE_FLAG_VALUES).join(', ')}`
          );
        }
        bits |= CONTENT_FEATURE_FLAG_VALUES[trimmed];
      }
      return bits;
    }

    addTool(
      'remove_pou_from_task',
      "Removes a Program POU from a task's call list in the project's Task Configuration. Removes only the call in that task; does not delete the POU object itself. Blocked while logged into a device -- disconnect first.",
      {
        projectFilePath: z.string().describe("Path to the project file."),
        applicationPath: z.string().optional().describe(APP_PATH_DESC),
        taskName: z.string().describe("Name of the task in the Task Configuration."),
        pouName: z.string().describe("Name of the Program POU to remove from the task's call list."),
      },
      async (args: { applicationPath?: string; projectFilePath: string; taskName: string; pouName: string }) => {
        const escProjPath = resolvePath(args.projectFilePath, workspaceDir);
        const script = scriptManager.prepareScriptWithHelpers(
          'remove_pou_from_task',
          {
            PROJECT_FILE_PATH: escProjPath, APPLICATION_PATH: appPathLiteral(args.applicationPath),
            TASK_NAME: args.taskName.trim(),
            POU_NAME: args.pouName.trim(),
          },
          ['ensure_project_open', 'select_application']
        );
        const result = await executor.executeScript(script);
        return await formatModifyingResponse(
          result,
          `POU '${args.pouName}' removed from task '${args.taskName}'. Project saved.`,
          escProjPath,
          mirrorCtx
        );
      }
    )

  addTool(
      'update_device_type',
      "Change a project's PLC device type in-place, preserving the Application / POU / library subtree underneath. Wraps ScriptObject.update(device_id) per the CODESYS Forge snippet (forge.codesys.com/tol/scripting/snippets/20/). Used for retargeting between device families (e.g. WAGO PFC200 -> CODESYS Control for Raspberry Pi MC SL when porting a project to a Linux PLC). NOT a fallback to remove+add: if the in-place update raises, the tool fails loud rather than destroying the subtree.",
      {
        projectFilePath: z.string().describe("Path to the project file."),
        applicationPath: z.string().optional().describe(APP_PATH_DESC),
        targetDeviceName: z.string().describe("Substring of the target device's display name in the CODESYS device repository (e.g. 'CODESYS Control for Raspberry Pi MC SL', 'CODESYS Control for Linux ARM64 SL', 'CODESYS Control Win V3 x64'). Required."),
        devicePath: z.string().optional().describe("Slash-separated path under the project root to the device to update (e.g. 'MainPLC'). Omit to auto-pick the first device with a configured gateway+address (the deployed PLC on a typical project), falling back to the first top-level device if no routes are configured yet."),
        targetVersion: z.string().optional().describe("Exact target device version (e.g. '4.13.0.0'). Omit to use the newest installed version that is not newer than the running CODESYS (the device repository is shared by every install, so SP18 also sees SP22's descriptions)."),
      },
      async (args: { applicationPath?: string; projectFilePath: string; targetDeviceName: string; devicePath?: string; targetVersion?: string }) => {
        const escProjPath = resolvePath(args.projectFilePath, workspaceDir);
        const script = scriptManager.prepareScriptWithHelpers(
          'update_device_type',
          {
            PROJECT_FILE_PATH: escProjPath, APPLICATION_PATH: appPathLiteral(args.applicationPath),
            DEVICE_PATH: (args.devicePath ?? '').trim(),
            TARGET_NAME: args.targetDeviceName.trim(),
            TARGET_VERSION: (args.targetVersion ?? '').trim(),
          },
          ['ensure_project_open', 'select_application']
        );
        const result = await executor.executeScript(script, 120_000);
        return await formatModifyingResponse(
          result,
          `Device updated to '${args.targetDeviceName}'${args.targetVersion ? ` (${args.targetVersion})` : ''} in ${args.projectFilePath}. Application/POU/library subtree preserved.`,
          escProjPath,
          mirrorCtx
        );
      }
    )

  addTool(
      'add_device',
      "Add a new child device under an existing parent device in the project tree. Wraps ScriptDeviceObject.add(name, device_id) per the CODESYS scripting API. Used to attach communication-stack sub-devices to a PLC (e.g. 'Modbus TCP Server' under an Ethernet adapter, 'Ethernet' under the top-level PLC). Idempotent: if a child with the same deviceName already exists under the parent, no-ops with a confirmation message rather than creating a duplicate. Refuses if the device repository has no match for targetDeviceName -- inspect Tools > Device Repository for installed device descriptors before retrying.",
      {
        projectFilePath: z.string().describe("Path to the project file."),
        parentPath: z.string().describe("Slash-separated path to the parent device under which the new child device should be added (e.g. 'MainPLC' to add an Ethernet adapter under the PLC, or 'MainPLC/Ethernet1' to add a Modbus TCP Server under an Ethernet)."),
        deviceName: z.string().describe("Name for the new device node in the project tree (e.g. 'OBS', 'GPIOs_A_B'). This name becomes the auto-generated global variable for IO mapping, so match the references in your code (e.g. if FB_PLCStatus.st reads 'OBS.uiClientConnections', name the device 'OBS')."),
        targetDeviceName: z.string().describe("Substring of the target device's display name in the CODESYS device repository (e.g. 'Modbus TCP Server', 'Ethernet', 'Modbus TCP Slave Device' for older installs). Required. Inspect Tools > Device Repository if unsure."),
        targetVersion: z.string().optional().describe("Exact target device version (e.g. '4.5.0.0'). Omit to use the newest version that is not newer than the running CODESYS."),
      },
      async (args: { projectFilePath: string; parentPath: string; deviceName: string; targetDeviceName: string; targetVersion?: string }) => {
        const escProjPath = resolvePath(args.projectFilePath, workspaceDir);
        const script = scriptManager.prepareScriptWithHelpers(
          'add_device',
          {
            PROJECT_FILE_PATH: escProjPath,
            PARENT_PATH: args.parentPath.trim(),
            DEVICE_NAME: args.deviceName.trim(),
            TARGET_NAME: args.targetDeviceName.trim(),
            TARGET_VERSION: (args.targetVersion ?? '').trim(),
          },
          ['ensure_project_open']
        );
        const result = await executor.executeScript(script, 120_000);
        return await formatModifyingResponse(
          result,
          `Device '${args.deviceName}' (type '${args.targetDeviceName}'${args.targetVersion ? `, version ${args.targetVersion}` : ''}) added under '${args.parentPath}' in ${args.projectFilePath}.`,
          escProjPath,
          mirrorCtx
        );
      }
    )

  addTool(
      'create_boot_application',
      "Creates a boot application. online=true: creates it directly ON the connected device (survives reboot). online=false (default): writes an offline .app boot file (outputPath, or '<application>.app' next to the project) — requires the project to be compiled first (compile_project).",
      {
        projectFilePath: z.string().describe("Path to the project file."),
        applicationPath: z.string().optional().describe(APP_PATH_DESC),
        online: z.boolean().optional().describe("true = create on the connected device; false/omitted = write offline .app file."),
        outputPath: z.string().optional().describe("Offline only: where to write the .app file. Relative paths resolve against the project directory. Omit for '<application>.app' next to the project."),
      },
      async (args: { applicationPath?: string; projectFilePath: string; online?: boolean; outputPath?: string }) => {
        const escaped = resolvePath(args.projectFilePath, workspaceDir);
        const outPath = args.outputPath ?? '';
        const uncErr = outPath ? uncPathError(outPath) : null;
        if (uncErr) {
          return { content: [{ type: 'text' as const, text: uncErr }], isError: true };
        }
        const script = scriptManager.prepareScriptWithHelpers(
          'create_boot_application',
          {
            PROJECT_FILE_PATH: escaped, APPLICATION_PATH: appPathLiteral(args.applicationPath),
            ONLINE_MODE: pyBool(args.online ?? false),
            OUTPUT_PATH: outPath,
          },
          ONLINE_HELPERS
        );
        const result = await executor.executeScript(script, 180_000);
        return formatToolResponse(
          result,
          args.online
            ? 'Boot application created on device.'
            : `Offline boot application file created${outPath ? `: ${outPath}` : ' (default location next to project)'}.`
        );
      }
    )

  addTool(
      'source_download',
      "Downloads the project SOURCE archive onto the connected PLC (online_device.download_source), so the source can later be recovered from the device. compact=true stores only the current device's PLC + applications. Must be connected first. Refuses a project with unsaved changes (CODESYS would ask to save it; save_project first).",
      {
        projectFilePath: z.string().describe("Path to the project file."),
        applicationPath: z.string().optional().describe(APP_PATH_DESC),
        compact: z.boolean().optional().describe("true = only the current device's PLC and applications; false/omitted = all PLCs and applications in the project."),
      },
      async (args: { applicationPath?: string; projectFilePath: string; compact?: boolean }) => {
        const escaped = resolvePath(args.projectFilePath, workspaceDir);
        const script = scriptManager.prepareScriptWithHelpers(
          'source_download',
          { PROJECT_FILE_PATH: escaped, APPLICATION_PATH: appPathLiteral(args.applicationPath), COMPACT: pyBool(args.compact ?? false) },
          ONLINE_HELPERS
        );
        const result = await executor.executeScript(script, 300_000);
        return formatToolResponse(result, 'Source archive downloaded to device.');
      }
    )

  addTool(
      'source_upload',
      "Uploads the SOURCE archive stored on the connected PLC and saves it locally as a project archive (usually .prj). Must be connected first; the device must contain a source download (see source_download).",
      {
        projectFilePath: z.string().describe("Path to the project file."),
        applicationPath: z.string().optional().describe(APP_PATH_DESC),
        archivePath: z.string().describe("Local path to save the uploaded project archive to (e.g. 'C:/temp/uploaded.prj')."),
      },
      async (args: { applicationPath?: string; projectFilePath: string; archivePath: string }) => {
        const escaped = resolvePath(args.projectFilePath, workspaceDir);
        const escArchive = resolvePath(args.archivePath, workspaceDir);
        const uncErr = uncPathError(escArchive);
        if (uncErr) {
          return { content: [{ type: 'text' as const, text: uncErr }], isError: true };
        }
        const script = scriptManager.prepareScriptWithHelpers(
          'source_upload',
          { PROJECT_FILE_PATH: escaped, APPLICATION_PATH: appPathLiteral(args.applicationPath), ARCHIVE_PATH: escArchive },
          ONLINE_HELPERS
        );
        const result = await executor.executeScript(script, 300_000);
        return formatToolResponse(result, `Source archive uploaded from device to: ${escArchive}`);
      }
    )

  addTool(
      'plc_file_list',
      "Lists files and directories in a directory on the connected PLC's filesystem (get_file_list_of_directory). Returns kind/name/size/mtime rows. Read-only. Must be connected first.",
      {
        projectFilePath: z.string().describe("Path to the project file."),
        applicationPath: z.string().optional().describe(APP_PATH_DESC),
        plcDirectory: z.string().optional().describe("Remote directory on the PLC (e.g. 'PlcLogic'). Omit/empty for the PLC's root file area."),
      },
      async (args: { applicationPath?: string; projectFilePath: string; plcDirectory?: string }) => {
        const escaped = resolvePath(args.projectFilePath, workspaceDir);
        const script = scriptManager.prepareScriptWithHelpers(
          'plc_file_list',
          { PROJECT_FILE_PATH: escaped, APPLICATION_PATH: appPathLiteral(args.applicationPath), PLC_DIRECTORY: pyStringLiteral(args.plcDirectory ?? '') },
          ONLINE_HELPERS
        );
        const result = await executor.executeScript(script, 60_000);
        const success = result.success && result.output.includes('SCRIPT_SUCCESS');
        if (!success) {
          return formatToolResponse(result, '');
        }
        const body = extractMarkerText(result.output, '### FILES_START ###', '### FILES_END ###');
        const header = `PLC directory '${args.plcDirectory || '<root>'}' (kind\tname\tsize\tmodified):`;
        return { content: [{ type: 'text' as const, text: body ? `${header}\n${body}` : `${header}\n<empty>` }], isError: false };
      }
    )

  addTool(
      'plc_file_transfer',
      "Transfers a single file between the local machine and the connected PLC's filesystem. direction 'to_plc' copies localPath onto the PLC (CODESYS download_file); 'from_plc' copies plcPath to the local machine (upload_file). Must be connected first.",
      {
        projectFilePath: z.string().describe("Path to the project file."),
        applicationPath: z.string().optional().describe(APP_PATH_DESC),
        direction: z.enum(['to_plc', 'from_plc']).describe("'to_plc' = local file onto PLC; 'from_plc' = PLC file to local machine."),
        localPath: z.string().describe("Local file path (source for to_plc, destination for from_plc)."),
        plcPath: z.string().describe("Remote path on the PLC (destination for to_plc, source for from_plc)."),
        forceOverwrite: z.boolean().optional().describe("Overwrite the destination if it already exists. Default false."),
      },
      async (args: { applicationPath?: string; projectFilePath: string; direction: 'to_plc' | 'from_plc'; localPath: string; plcPath: string; forceOverwrite?: boolean }) => {
        const escaped = resolvePath(args.projectFilePath, workspaceDir);
        const escLocal = resolvePath(args.localPath, workspaceDir);
        const uncErr = uncPathError(escLocal);
        if (uncErr) {
          return { content: [{ type: 'text' as const, text: uncErr }], isError: true };
        }
        const script = scriptManager.prepareScriptWithHelpers(
          'plc_file_transfer',
          {
            PROJECT_FILE_PATH: escaped, APPLICATION_PATH: appPathLiteral(args.applicationPath),
            DIRECTION: args.direction,
            LOCAL_PATH: escLocal,
            PLC_PATH: pyStringLiteral(args.plcPath),
            FORCE_OVERWRITE: pyBool(args.forceOverwrite ?? false),
          },
          ONLINE_HELPERS
        );
        const result = await executor.executeScript(script, 300_000);
        return formatToolResponse(
          result,
          args.direction === 'to_plc'
            ? `File transferred to PLC: ${escLocal} -> ${args.plcPath}`
            : `File transferred from PLC: ${args.plcPath} -> ${escLocal}`
        );
      }
    )

  addTool(
      'plc_file_delete',
      "Deletes a file (or directory) on the connected PLC's filesystem. DESTRUCTIVE — confirm with the user before deleting anything you did not create. Must be connected first.",
      {
        projectFilePath: z.string().describe("Path to the project file."),
        applicationPath: z.string().optional().describe(APP_PATH_DESC),
        plcPath: z.string().describe("Remote path on the PLC to delete."),
        isDirectory: z.boolean().optional().describe("true if plcPath is a directory. Default false (file)."),
        recursive: z.boolean().optional().describe("Directories only: delete recursively. Default false."),
      },
      async (args: { applicationPath?: string; projectFilePath: string; plcPath: string; isDirectory?: boolean; recursive?: boolean }) => {
        const escaped = resolvePath(args.projectFilePath, workspaceDir);
        const script = scriptManager.prepareScriptWithHelpers(
          'plc_file_delete',
          {
            PROJECT_FILE_PATH: escaped, APPLICATION_PATH: appPathLiteral(args.applicationPath),
            PLC_PATH: pyStringLiteral(args.plcPath),
            IS_DIRECTORY: pyBool(args.isDirectory ?? false),
            RECURSIVE: pyBool(args.recursive ?? false),
          },
          ONLINE_HELPERS
        );
        const result = await executor.executeScript(script, 60_000);
        return formatToolResponse(result, `Deleted on PLC: ${args.plcPath}`);
      }
    )

  addTool(
      'save_project_archive',
      "Saves the project as a .projectarchive (project.save_archive) with the default additional categories — the standard way to hand a complete project (incl. libraries/devices) to someone else.",
      {
        projectFilePath: z.string().describe("Path to the project file."),
        archivePath: z.string().describe("Path to write the .projectarchive to."),
        comment: z.string().optional().describe("Optional archive comment."),
      },
      async (args: { projectFilePath: string; archivePath: string; comment?: string }) => {
        const escaped = resolvePath(args.projectFilePath, workspaceDir);
        const escArchive = resolvePath(args.archivePath, workspaceDir);
        const uncErr = uncPathError(escArchive);
        if (uncErr) {
          return { content: [{ type: 'text' as const, text: uncErr }], isError: true };
        }
        const script = scriptManager.prepareScriptWithHelpers(
          'save_project_archive',
          { PROJECT_FILE_PATH: escaped, ARCHIVE_PATH: escArchive, COMMENT: pyStringLiteral(args.comment ?? '') },
          ['ensure_project_open']
        );
        const result = await executor.executeScript(script, 300_000);
        return formatToolResponse(result, `Project archive saved: ${escArchive}`);
      }
    )

  addTool(
      'save_as_compiled_library',
      "Saves the primary project as a .compiled_library (project.save_as_compiled_library). Omit destination for '<project>.compiled_library' next to the project. The project should compile cleanly first (compile_project).",
      {
        projectFilePath: z.string().describe("Path to the project file."),
        destination: z.string().optional().describe("Destination file or existing directory. Omit for '<project>.compiled_library' next to the project."),
      },
      async (args: { projectFilePath: string; destination?: string }) => {
        const escaped = resolvePath(args.projectFilePath, workspaceDir);
        const escDest = args.destination ? resolvePath(args.destination, workspaceDir) : '';
        const uncErr = escDest ? uncPathError(escDest) : null;
        if (uncErr) {
          return { content: [{ type: 'text' as const, text: uncErr }], isError: true };
        }
        const script = scriptManager.prepareScriptWithHelpers(
          'save_as_compiled_library',
          { PROJECT_FILE_PATH: escaped, DESTINATION: escDest },
          ['ensure_project_open']
        );
        const result = await executor.executeScript(script, 300_000);
        return formatToolResponse(result, `Compiled library saved${escDest ? `: ${escDest}` : ' (default location next to project)'}.`);
      }
    )

  addTool(
      'export_native',
      "Exports project objects in the CODESYS NATIVE export format (project.export_native) — lossless for CODESYS-to-CODESYS transfer (unlike PLCopenXML). Omit objectPath to export all top-level objects.",
      {
        projectFilePath: z.string().describe("Path to the project file."),
        destination: z.string().describe("Destination export file path."),
        objectPath: z.string().optional().describe("Subtree to export. Omit for all top-level objects."),
        recursive: z.boolean().optional().describe("Include children recursively. Default true."),
      },
      async (args: { projectFilePath: string; destination: string; objectPath?: string; recursive?: boolean }) => {
        const escaped = resolvePath(args.projectFilePath, workspaceDir);
        const escDest = resolvePath(args.destination, workspaceDir);
        const uncErr = uncPathError(escDest);
        if (uncErr) {
          return { content: [{ type: 'text' as const, text: uncErr }], isError: true };
        }
        const script = scriptManager.prepareScriptWithHelpers(
          'export_native',
          {
            PROJECT_FILE_PATH: escaped,
            DESTINATION: escDest,
            OBJECT_PATH: args.objectPath ? sanitizePouPath(args.objectPath) : '',
            RECURSIVE: pyBool(args.recursive ?? true),
          },
          ['ensure_project_open', 'find_object_by_path']
        );
        const result = await executor.executeScript(script, 120_000);
        return formatToolResponse(result, `Native export written to: ${escDest}`);
      }
    )

  addTool(
      'import_native',
      "Imports a CODESYS native export file and saves. Pass parentObjectPath to import UNDER that object (ScriptObject.import_native) -- e.g. 'Application/CanLib' to land a library subtree inside an application. Omit it to import at the project top level (the POU pool) -- note that root-level objects CANNOT be moved into an application afterwards, so pick the right parent up front.",
      {
        projectFilePath: z.string().describe("Path to the project file."),
        importPath: z.string().describe("Path of the native export file to import."),
        parentObjectPath: z.string().optional().describe("Object path to import under (e.g. 'Application/CanLib'). Omit for project top level."),
      },
      async (args: { projectFilePath: string; importPath: string; parentObjectPath?: string }) => {
        const escaped = resolvePath(args.projectFilePath, workspaceDir);
        const escImport = resolvePath(args.importPath, workspaceDir);
        const script = scriptManager.prepareScriptWithHelpers(
          'import_native',
          {
            PROJECT_FILE_PATH: escaped,
            IMPORT_PATH: escImport,
            PARENT_OBJECT_PATH: args.parentObjectPath ? sanitizePouPath(args.parentObjectPath) : '',
          },
          ['ensure_project_open', 'find_object_by_path']
        );
        const result = await executor.executeScript(script, 120_000);
        return await formatModifyingResponse(result, `Native import from: ${escImport}. Project saved.`, escaped, mirrorCtx);
      }
    )

  addTool(
      'set_project_info',
      "Sets fields on the Project Information object (company/title/version/author/description) and saves the project. Only provided fields are changed. NOTE: prefer bump_project_version for version bumps — it also maintains the _MCP_PROJECT_VERSION GVL.",
      {
        projectFilePath: z.string().describe("Path to the project file."),
        company: z.string().optional().describe("Company field."),
        title: z.string().optional().describe("Title field."),
        version: z.string().optional().describe("Version field (e.g. '1.2.3.4')."),
        author: z.string().optional().describe("Author field."),
        description: z.string().optional().describe("Description field."),
      },
      async (args: { projectFilePath: string; company?: string; title?: string; version?: string; author?: string; description?: string }) => {
        const escaped = resolvePath(args.projectFilePath, workspaceDir);
        if (!args.company && !args.title && !args.version && !args.author && !args.description) {
          return { content: [{ type: 'text' as const, text: 'Error: provide at least one field to set.' }], isError: true };
        }
        const script = scriptManager.prepareScriptWithHelpers(
          'set_project_info',
          {
            PROJECT_FILE_PATH: escaped,
            COMPANY: pyStringLiteral(args.company ?? ''),
            TITLE: pyStringLiteral(args.title ?? ''),
            VERSION: pyStringLiteral(args.version ?? ''),
            AUTHOR: pyStringLiteral(args.author ?? ''),
            DESCRIPTION: pyStringLiteral(args.description ?? ''),
          },
          ['ensure_project_open']
        );
        const result = await executor.executeScript(script);
        return await formatModifyingResponse(result, 'Project info updated and saved.', escaped, mirrorCtx);
      }
    )

  addTool(
      'get_compiler_version',
      "Reads the project's compiler version (project.get_compilerversion, scripting API 4.2.0.0+). Read-only.",
      {
        projectFilePath: z.string().describe("Path to the project file."),
      },
      async (args: { projectFilePath: string }) => {
        const escaped = resolvePath(args.projectFilePath, workspaceDir);
        const script = scriptManager.prepareScriptWithHelpers(
          'get_compiler_version',
          { PROJECT_FILE_PATH: escaped },
          ['ensure_project_open', 'net_access']
        );
        const result = await executor.executeScript(script);
        const success = result.success && result.output.includes('SCRIPT_SUCCESS');
        if (!success) {
          return formatToolResponse(result, '');
        }
        const m = result.output.match(/Compiler Version:\s*(.+)/);
        return { content: [{ type: 'text' as const, text: `Compiler version: ${m ? m[1].trim() : 'unknown'}` }], isError: false };
      }
    )

  addTool(
      'set_compiler_version_to_newest',
      "Sets the project's compiler version to the newest available on this CODESYS install (project.set_compilerversion_to_newest, scripting API 4.2.0.0+) and saves. Changes code generation — recompile and retest afterwards.",
      {
        projectFilePath: z.string().describe("Path to the project file."),
      },
      async (args: { projectFilePath: string }) => {
        const escaped = resolvePath(args.projectFilePath, workspaceDir);
        const script = scriptManager.prepareScriptWithHelpers(
          'set_compiler_version_to_newest',
          { PROJECT_FILE_PATH: escaped },
          ['ensure_project_open', 'net_access']
        );
        const result = await executor.executeScript(script);
        return await formatModifyingResponse(result, 'Compiler version set to newest. Project saved.', escaped, mirrorCtx);
      }
    )

  addTool(
      'set_active_application',
      "Makes one application the project's ACTIVE application (project.active_application) and saves the project, so every following build/online/version tool acts on it. Only needed in multi-device projects. Accepts the full path ('Master/Plc Logic/Application'), the device name ('Master') or a unique application name; use list_applications to see the candidates. Alternatively pass applicationPath directly to the individual tools.",
      {
        projectFilePath: z.string().describe("Path to the project file."),
        applicationPath: z.string().describe("Application to activate: full path, device name, or unique application name."),
      },
      async (args: { projectFilePath: string; applicationPath: string }) => {
        const escaped = resolvePath(args.projectFilePath, workspaceDir);
        const script = scriptManager.prepareScriptWithHelpers(
          'set_active_application',
          { PROJECT_FILE_PATH: escaped, APPLICATION_PATH: appPathLiteral(args.applicationPath) },
          ['ensure_project_open', 'select_application']
        );
        const result = await executor.executeScript(script);
        const success = result.success && result.output.includes('SCRIPT_SUCCESS');
        if (!success) {
          return formatToolResponse(result, '');
        }
        const m = result.output.match(/Active application:\s*(.+)/);
        return {
          content: [{ type: 'text' as const, text: `Active application: ${m ? m[1].trim() : args.applicationPath}. Project saved.` }],
          isError: false,
        };
      }
    )

  addTool(
      'set_nvl_sender',
      "Turns an existing GVL into a Network Variable List SENDER (UDP) or updates its network properties: list identifier, task, cyclic interval, broadcast address, port, pack/checksum/acknowledge flags. Uses the IDE's Automation Platform API (no scripting-API equivalent exists). Saves the project. Multi-device projects: pass applicationPath or a full gvlPath ('Master/Plc Logic/Application/GVL_NvlTx').",
      {
        projectFilePath: z.string().describe("Path to the project file."),
        applicationPath: z.string().optional().describe(APP_PATH_DESC),
        gvlPath: z.string().describe("Path of the GVL to make a sender (e.g. 'Application/GVL_NvlTx' or 'Master/Plc Logic/Application/GVL_NvlTx')."),
        listIdentifier: z.number().int().min(1).describe("NVL list identifier (COB-ID), unique per sender on the network."),
        taskName: z.string().describe("Task that sends the list (e.g. 'MainTask')."),
        port: z.number().int().optional().describe("UDP port. Default 1202."),
        broadcastAddress: z.string().optional().describe("UDP broadcast address. Default '255.255.255.255'."),
        interval: z.string().optional().describe("Cyclic transmission interval as IEC TIME literal. Default 'T#100ms'."),
        minGap: z.string().optional().describe("Minimum gap for on-change transmission. Default 'T#20ms'."),
        cyclic: z.boolean().optional().describe("Cyclic transmission. Default true."),
        onChange: z.boolean().optional().describe("Transmit on change. Default false."),
        packVariables: z.boolean().optional().describe("Pack variables. Default true."),
        checksum: z.boolean().optional().describe("Transmit checksum. Default false."),
        acknowledge: z.boolean().optional().describe("Acknowledgement. Default false."),
      },
      async (args: { projectFilePath: string; applicationPath?: string; gvlPath: string; listIdentifier: number; taskName: string; port?: number; broadcastAddress?: string; interval?: string; minGap?: string; cyclic?: boolean; onChange?: boolean; packVariables?: boolean; checksum?: boolean; acknowledge?: boolean }) => {
        const escaped = resolvePath(args.projectFilePath, workspaceDir);
        const script = scriptManager.prepareScriptWithHelpers(
          'set_nvl_sender',
          {
            PROJECT_FILE_PATH: escaped,
            APPLICATION_PATH: appPathLiteral(args.applicationPath),
            GVL_PATH: pyStringLiteral(sanitizePouPath(args.gvlPath)),
            LIST_IDENTIFIER: String(args.listIdentifier),
            TASK_NAME: pyStringLiteral(args.taskName),
            PORT: String(args.port ?? 1202),
            BROADCAST_ADDRESS: pyStringLiteral(args.broadcastAddress ?? '255.255.255.255'),
            INTERVAL: pyStringLiteral(args.interval ?? 'T#100ms'),
            MIN_GAP: pyStringLiteral(args.minGap ?? 'T#20ms'),
            CYCLIC: pyBool(args.cyclic ?? true),
            ON_CHANGE: pyBool(args.onChange ?? false),
            PACK_VARIABLES: pyBool(args.packVariables ?? true),
            CHECKSUM: pyBool(args.checksum ?? false),
            ACKNOWLEDGE: pyBool(args.acknowledge ?? false),
          },
          ['ensure_project_open', 'select_application', 'find_object_by_path', 'net_access']
        );
        const result = await executor.executeScript(script, 120_000);
        const success = result.success && result.output.includes('SCRIPT_SUCCESS');
        if (!success) {
          return formatToolResponse(result, '');
        }
        const a = result.output.indexOf('### NVL_SENDER_START ###');
        const b = result.output.indexOf('### NVL_SENDER_END ###');
        const summary = a !== -1 && b !== -1 && a < b ? result.output.substring(a + 24, b).trim() : '';
        return { content: [{ type: 'text' as const, text: `NVL sender configured on '${args.gvlPath}' (list ${args.listIdentifier}, task ${args.taskName}). Project saved.${summary ? `\n${summary}` : ''}` }], isError: false };
      }
    )

  addTool(
      'create_nvl_receiver',
      "Adds a 'Network Variable List (Receiver)' object under an application (or updates an existing one with that name) and binds it to a sender GVL: sender, task, list identifier, UDP port/broadcast. Uses the Automation Platform API. Saves the project. If the object factory call is rejected on this CODESYS build, the error lists the object manager's members so the tool can be adjusted.",
      {
        projectFilePath: z.string().describe("Path to the project file."),
        applicationPath: z.string().optional().describe(APP_PATH_DESC),
        receiverName: z.string().describe("Name of the receiver object (e.g. 'NVL_Rx_Node1')."),
        parentPath: z.string().describe("Where to create it (e.g. 'Master/Plc Logic/Application')."),
        senderGvlPath: z.string().describe("Path of the sender GVL in this project (e.g. 'Slave/Plc Logic/Application/GVL_NvlTx')."),
        taskName: z.string().describe("Task that receives the list (e.g. 'MainTask')."),
        listIdentifier: z.number().int().min(1).describe("List identifier of the sender."),
        port: z.number().int().optional().describe("UDP port. Default 1202."),
        broadcastAddress: z.string().optional().describe("UDP broadcast address. Default '255.255.255.255'."),
      },
      async (args: { projectFilePath: string; applicationPath?: string; receiverName: string; parentPath: string; senderGvlPath: string; taskName: string; listIdentifier: number; port?: number; broadcastAddress?: string }) => {
        const escaped = resolvePath(args.projectFilePath, workspaceDir);
        const script = scriptManager.prepareScriptWithHelpers(
          'create_nvl_receiver',
          {
            PROJECT_FILE_PATH: escaped,
            APPLICATION_PATH: appPathLiteral(args.applicationPath),
            RECEIVER_NAME: pyStringLiteral(args.receiverName),
            PARENT_PATH: pyStringLiteral(sanitizePouPath(args.parentPath)),
            SENDER_GVL_PATH: pyStringLiteral(sanitizePouPath(args.senderGvlPath)),
            TASK_NAME: pyStringLiteral(args.taskName),
            LIST_IDENTIFIER: String(args.listIdentifier),
            PORT: String(args.port ?? 1202),
            BROADCAST_ADDRESS: pyStringLiteral(args.broadcastAddress ?? '255.255.255.255'),
          },
          ['ensure_project_open', 'select_application', 'find_object_by_path', 'net_access']
        );
        const result = await executor.executeScript(script, 120_000);
        const success = result.success && result.output.includes('SCRIPT_SUCCESS');
        if (!success) {
          return formatToolResponse(result, '');
        }
        const a = result.output.indexOf('### NVL_RECEIVER_START ###');
        const b = result.output.indexOf('### NVL_RECEIVER_END ###');
        const summary = a !== -1 && b !== -1 && a < b ? result.output.substring(a + 26, b).trim() : '';
        return { content: [{ type: 'text' as const, text: `NVL receiver '${args.receiverName}' under '${args.parentPath}' bound to '${args.senderGvlPath}' (list ${args.listIdentifier}, task ${args.taskName}). Project saved.${summary ? `\n${summary}` : ''}` }], isError: false };
      }
    )

  addTool(
      'create_redundancy_config',
      "Adds the 'Redundancy Configuration' object to an application (or updates the existing one) and configures it without the GUI editor: redundancy link IPs/ports (1st and optional 2nd link), redundancy task, timeouts, auto sync, debug messages, sync-time trace, and which GVLs/POUs are excluded from synchronization (Registered Areas). Always creates the hidden PLC2 device object the editor normally creates on first open when it is missing (a missing one makes every compile pop 'The object GUID ... is not valid'). Optional online steps for the PLC2 path (both fail loudly if no address ends up bound; PLC1 is the application's own device, set it with rebind_device_to_scan_result): plc2Address binds PLC2 to an address and is the only option that works for a PLC a UDP scan cannot see, such as an SSH-tunnelled one (live-proven); plc2Gateway + plc2DeviceName instead runs the editor's 'Set Path PLC2' batch command, which matches a gateway scan result by name (only its failure path has been exercised so far). writeSettings=true first connects to both PLCs, then runs the editor's 'Write' batch command, which pushes the settings to BOTH PLCs and assigns PlcIdent 1/2; they apply after a runtime restart. On WAGO PFC200 FW31 they land in /home/codesys_root/CODESYSControl.cfg ([CmpRedundancyConnectionIP] + [CmpRedundancy]), not in the eRUNTIME.cfg of WAGO's older how-to. writeSettings requires the PLC2 path. For the online steps pass deviceUser+devicePassword; do not ask the user to fill in a login. A Write failure after the reachability check is shown as an error message box. OPEN BUG (2026-10-01): plc2Address through an SSH tunnel failed with 'SetActivePath failed for 127.0.0.1:11746 via gateway Gateway-1: None'; the PLC2 path is not needed when both PLCs already hold the settings, because PLC2 receives the boot application from PLC1. Only the fields you pass are changed. Saves the project. Needs the CODESYS Redundancy add-on in the IDE profile. KNOWN GAP: unlike the GUI editor, the tool does not populate the object's internal CyclicUpdate list (the editor's per-object 'update cyclic' flag), so a tool-made configuration has no cyclically-updated areas; set them in the editor if the application needs them.",
      {
        projectFilePath: z.string().describe("Path to the project file."),
        applicationPath: z.string().optional().describe(APP_PATH_DESC),
        parentPath: z.string().describe("The application that gets the redundancy object (e.g. 'Application' or 'PLC1/Plc Logic/Application')."),
        objectName: z.string().optional().describe("Object name when creating. Default 'Redundancy Configuration'. Ignored when the application already has one."),
        plc1LinkIp: z.string().optional().describe("1st redundancy link: IP address of PLC1."),
        plc2LinkIp: z.string().optional().describe("1st redundancy link: IP address of PLC2."),
        linkPort: z.number().int().min(1).max(65535).optional().describe("1st redundancy link UDP port (IDE default 1205)."),
        useSecondLink: z.boolean().optional().describe("Use a 2nd redundancy link."),
        plc1SecondLinkIp: z.string().optional().describe("2nd redundancy link: IP address of PLC1."),
        plc2SecondLinkIp: z.string().optional().describe("2nd redundancy link: IP address of PLC2."),
        secondLinkPort: z.number().int().min(1).max(65535).optional().describe("2nd redundancy link UDP port."),
        taskName: z.string().optional().describe("Redundancy task (must be cyclic), e.g. 'MainTask'."),
        timeoutMs: z.number().int().min(1).optional().describe("'Timeout (ms)' on the General tab (StandbyWaitTime). WAGO's how-to: must be lower than the redundancy task cycle time; their example uses 30."),
        syncTimeoutMs: z.number().int().min(0).optional().describe("'Synchronization timeout (ms)' (SyncWaitTime). WAGO example: 300."),
        bootUpWaitTimeMs: z.number().int().min(0).optional().describe("Bootup timeout (ms) (BootUpWaitTime). IDE default 5000."),
        autoSync: z.boolean().optional().describe("Auto sync: re-pair automatically after the link comes back."),
        dataSyncAlways: z.boolean().optional().describe("Data sync always."),
        debugMessages: z.boolean().optional().describe("Debug messages in the runtime log."),
        syncTimeTrace: z.boolean().optional().describe("Record the needed sync time in the system trace."),
        nonRedundantObjects: z.array(z.string()).optional().describe("GVLs/programs to EXCLUDE from synchronization (untick in Registered Areas), e.g. ['Application/GVL_NoSync']."),
        redundantObjects: z.array(z.string()).optional().describe("GVLs/programs to include again (re-tick in Registered Areas)."),
        plc2Gateway: z.string().optional().describe("Online: gateway NAME used to reach PLC2 (e.g. 'Gateway-1'). Defaults to 'Gateway-1' when plc2Address is given. Needed with plc2DeviceName."),
        plc2DeviceName: z.string().optional().describe("Online: device name of PLC2 exactly as the network scan shows it (e.g. 'PFC200V3-4F1A5F'). Mutually exclusive with plc2Address."),
        plc2Address: z.string().optional().describe("Online: bind PLC2 by ADDRESS instead of by scan name - 'ip[:port]' (e.g. '127.0.0.1:11746' for an SSH-tunnelled PLC, or '192.0.2.207') or a system address in brackets ('[0301.5029]'). Use this when the gateway cannot see the PLC in a UDP scan, which is the case for tunnels. Mutually exclusive with plc2DeviceName."),
        writeSettings: z.boolean().optional().describe("Online: push the settings to both PLCs (the editor's Write button). Default false."),
        deviceUser: z.string().optional().describe("Device user, pre-registered via set_default_credentials. Always pass it (admin on WAGO PLCs). Falls back to env CODESYS_DEVICE_USER."),
        devicePassword: z.string().optional().describe("Device password for the online steps. Falls back to env CODESYS_DEVICE_PASSWORD."),
      },
      async (args: {
        projectFilePath: string; applicationPath?: string; parentPath: string; objectName?: string;
        plc1LinkIp?: string; plc2LinkIp?: string; linkPort?: number; useSecondLink?: boolean;
        plc1SecondLinkIp?: string; plc2SecondLinkIp?: string; secondLinkPort?: number; taskName?: string;
        timeoutMs?: number; syncTimeoutMs?: number; bootUpWaitTimeMs?: number; autoSync?: boolean;
        dataSyncAlways?: boolean; debugMessages?: boolean; syncTimeTrace?: boolean;
        nonRedundantObjects?: string[]; redundantObjects?: string[];
        plc2Gateway?: string; plc2DeviceName?: string; plc2Address?: string; writeSettings?: boolean;
        deviceUser?: string; devicePassword?: string;
      }) => {
        if (args.plc2DeviceName && args.plc2Address) {
          return { content: [{ type: 'text' as const, text: 'Give either plc2DeviceName (bind by scan) or plc2Address (bind by address), not both.' }], isError: true };
        }
        if (args.plc2DeviceName && !args.plc2Gateway) {
          return { content: [{ type: 'text' as const, text: 'plc2DeviceName needs plc2Gateway (the gateway whose scan is searched).' }], isError: true };
        }
        if (args.plc2Gateway && !args.plc2DeviceName && !args.plc2Address) {
          return { content: [{ type: 'text' as const, text: 'plc2Gateway needs plc2DeviceName or plc2Address.' }], isError: true };
        }
        const plc2Gateway = args.plc2Address ? (args.plc2Gateway ?? 'Gateway-1') : (args.plc2Gateway ?? '');
        const settings = buildRedundancySettings(args);
        const escaped = resolvePath(args.projectFilePath, workspaceDir);
        rememberDeviceCredentials(args.deviceUser, args.devicePassword, escaped);
        const deviceUser = args.deviceUser || rememberedDeviceUser(escaped);
        const devicePassword = args.devicePassword || rememberedDevicePassword(escaped);
        const script = scriptManager.prepareScriptWithHelpers(
          'create_redundancy_config',
          {
            PROJECT_FILE_PATH: escaped,
            APPLICATION_PATH: appPathLiteral(args.applicationPath),
            DEVICE_USER: pyStringLiteral(deviceUser),
            DEVICE_PASSWORD: pyStringLiteral(devicePassword),
            OBJECT_NAME: pyStringLiteral(args.objectName ?? 'Redundancy Configuration'),
            PARENT_PATH: pyStringLiteral(sanitizePouPath(args.parentPath)),
            SETTINGS_JSON: pyStringLiteral(JSON.stringify(settings)),
            NON_REDUNDANT_PATHS_JSON: pyStringLiteral(JSON.stringify((args.nonRedundantObjects ?? []).map(sanitizePouPath))),
            REDUNDANT_PATHS_JSON: pyStringLiteral(JSON.stringify((args.redundantObjects ?? []).map(sanitizePouPath))),
            PLC2_GATEWAY: pyStringLiteral(plc2Gateway),
            PLC2_DEVICE_NAME: pyStringLiteral(args.plc2DeviceName ?? ''),
            PLC2_ADDRESS: pyStringLiteral(args.plc2Address ?? ''),
            WRITE_SETTINGS: pyBool(args.writeSettings ?? false),
          },
          ['register_device_credentials', 'ensure_project_open', 'select_application', 'find_object_by_path', 'net_access']
        );
        const online = Boolean(plc2Gateway) || Boolean(args.writeSettings);
        const result = await executor.executeScript(script, online ? 240_000 : 120_000);
        const success = result.success && result.output.includes('SCRIPT_SUCCESS');
        if (!success) {
          return formatToolResponse(result, '');
        }
        const startMarker = '### REDUNDANCY_CONFIG_START ###';
        const a = result.output.indexOf(startMarker);
        const b = result.output.indexOf('### REDUNDANCY_CONFIG_END ###');
        let summary = a !== -1 && b !== -1 && a < b ? result.output.substring(a + startMarker.length, b).trim() : '';
        try { summary = summary ? JSON.stringify(JSON.parse(summary), null, 2) : ''; } catch { /* keep raw */ }
        return {
          content: [{ type: 'text' as const, text: `Redundancy Configuration under '${args.parentPath}' configured. Project saved.${summary ? `\n${summary}` : ''}` }],
          isError: false,
        };
      }
    )

  addTool(
      'application_build',
      "Runs a build action on the active application: 'generate_code' (full code generation, what F11 does), 'rebuild' (clean + build), or 'clean' (remove compile info for this application). For a plain incremental build use compile_project. Check results with get_compile_messages.",
      {
        projectFilePath: z.string().describe("Path to the project file."),
        applicationPath: z.string().optional().describe(APP_PATH_DESC),
        action: z.enum(['generate_code', 'rebuild', 'clean']).describe("Build action to run."),
      },
      async (args: { applicationPath?: string; projectFilePath: string; action: 'generate_code' | 'rebuild' | 'clean' }) => {
        const escaped = resolvePath(args.projectFilePath, workspaceDir);
        const script = scriptManager.prepareScriptWithHelpers(
          'application_build_action',
          { PROJECT_FILE_PATH: escaped, APPLICATION_PATH: appPathLiteral(args.applicationPath), ACTION: args.action },
          ['ensure_project_open', 'select_application']
        );
        const result = await executor.executeScript(script, 300_000);
        return formatToolResponse(result, `${args.action} executed. Use get_compile_messages for details.`);
      }
    )

  addTool(
      'check_online_change',
      "Checks whether an ONLINE CHANGE is currently possible for the active application (app.is_online_change_possible) — i.e. whether download_to_device would do an online change instead of a full download. Read-only.",
      {
        projectFilePath: z.string().describe("Path to the project file."),
        applicationPath: z.string().optional().describe(APP_PATH_DESC),
      },
      async (args: { applicationPath?: string; projectFilePath: string }) => {
        const escaped = resolvePath(args.projectFilePath, workspaceDir);
        const script = scriptManager.prepareScriptWithHelpers(
          'check_online_change',
          { PROJECT_FILE_PATH: escaped, APPLICATION_PATH: appPathLiteral(args.applicationPath) },
          ['ensure_project_open', 'select_application']
        );
        const result = await executor.executeScript(script);
        const success = result.success && result.output.includes('SCRIPT_SUCCESS');
        if (!success) {
          return formatToolResponse(result, '');
        }
        const m = result.output.match(/Online Change Possible:\s*(.+)/);
        return { content: [{ type: 'text' as const, text: `Online change possible: ${m ? m[1].trim() : 'unknown'}` }], isError: false };
      }
    )

  addTool(
      'get_signature_crc',
      "Reads the signature CRC of a POU (obj.get_signature_crc) — changes when the POU's public interface changes, useful for API-compatibility checks. Requires a successful build first (compile_project). Read-only.",
      {
        projectFilePath: z.string().describe("Path to the project file."),
        objectPath: z.string().describe("Path of the POU (e.g. 'Application/MyFB')."),
      },
      async (args: { projectFilePath: string; objectPath: string }) => {
        const escaped = resolvePath(args.projectFilePath, workspaceDir);
        const script = scriptManager.prepareScriptWithHelpers(
          'get_signature_crc',
          { PROJECT_FILE_PATH: escaped, OBJECT_PATH: sanitizePouPath(args.objectPath) },
          ['ensure_project_open', 'find_object_by_path']
        );
        const result = await executor.executeScript(script);
        const success = result.success && result.output.includes('SCRIPT_SUCCESS');
        if (!success) {
          return formatToolResponse(result, '');
        }
        const m = result.output.match(/Signature CRC:\s*(.+)/);
        return { content: [{ type: 'text' as const, text: `${args.objectPath} signature CRC: ${m ? m[1].trim() : 'unknown'}` }], isError: false };
      }
    )

  addTool(
      'set_exclude_from_build',
      "Sets or clears the 'Exclude from build' flag on an object (obj.exclude_from_build) and saves. Excluded objects are ignored by the compiler. Note a parent's true value overrides a child's false.",
      {
        projectFilePath: z.string().describe("Path to the project file."),
        objectPath: z.string().describe("Path of the object (e.g. 'Application/TestPOU')."),
        exclude: z.boolean().describe("true = exclude from build; false = include."),
      },
      async (args: { projectFilePath: string; objectPath: string; exclude: boolean }) => {
        const escaped = resolvePath(args.projectFilePath, workspaceDir);
        const script = scriptManager.prepareScriptWithHelpers(
          'set_exclude_from_build',
          {
            PROJECT_FILE_PATH: escaped,
            OBJECT_PATH: sanitizePouPath(args.objectPath),
            EXCLUDE: pyBool(args.exclude),
          },
          ['ensure_project_open', 'find_object_by_path']
        );
        const result = await executor.executeScript(script);
        return await formatModifyingResponse(
          result,
          `exclude_from_build=${args.exclude} set on '${args.objectPath}'. Project saved.`,
          escaped,
          mirrorCtx
        );
      }
    )

  addTool(
      'list_device_parameters',
      "Lists all device parameters of a device (device.device_parameters + each connector's parameters): scope, id, name, value, unit. Omit devicePath for the first device in the project. Read-only.",
      {
        projectFilePath: z.string().describe("Path to the project file."),
        devicePath: z.string().optional().describe("Tree path of the device. Omit for the first device in the project."),
      },
      async (args: { projectFilePath: string; devicePath?: string }) => {
        const escaped = resolvePath(args.projectFilePath, workspaceDir);
        const script = scriptManager.prepareScriptWithHelpers(
          'list_device_parameters',
          { PROJECT_FILE_PATH: escaped, DEVICE_PATH: args.devicePath ? sanitizePouPath(args.devicePath) : '' },
          DEVICE_HELPERS
        );
        const result = await executor.executeScript(script, 60_000);
        const success = result.success && result.output.includes('SCRIPT_SUCCESS');
        if (!success) {
          return formatToolResponse(result, '');
        }
        const body = extractMarkerText(result.output, '### PARAMS_START ###', '### PARAMS_END ###');
        return { content: [{ type: 'text' as const, text: `Device parameters (scope\tid\tname\tvalue\tunit):\n${body || '<none>'}` }], isError: false };
      }
    )

  addTool(
      'get_device_parameter',
      "Reads one device parameter's current value, found by name or id (see list_device_parameters). Read-only.",
      {
        projectFilePath: z.string().describe("Path to the project file."),
        devicePath: z.string().optional().describe("Tree path of the device. Omit for the first device."),
        parameterName: z.string().optional().describe("Parameter name (matches name or visible_name)."),
        parameterId: z.number().int().optional().describe("Parameter id (unique within its parameter list)."),
      },
      async (args: { projectFilePath: string; devicePath?: string; parameterName?: string; parameterId?: number }) => {
        const escaped = resolvePath(args.projectFilePath, workspaceDir);
        if (!args.parameterName && args.parameterId === undefined) {
          return { content: [{ type: 'text' as const, text: 'Error: provide parameterName or parameterId.' }], isError: true };
        }
        const script = scriptManager.prepareScriptWithHelpers(
          'set_device_parameter',
          {
            PROJECT_FILE_PATH: escaped,
            DEVICE_PATH: args.devicePath ? sanitizePouPath(args.devicePath) : '',
            PARAM_NAME: pyStringLiteral(args.parameterName ?? ''),
            PARAM_ID: args.parameterId !== undefined ? String(args.parameterId) : '',
            NEW_VALUE: pyStringLiteral(''),
            GET_ONLY: 'True',
            ELEMENT_INDEX: '',
          },
          DEVICE_HELPERS
        );
        const result = await executor.executeScript(script, 60_000);
        const success = result.success && result.output.includes('SCRIPT_SUCCESS');
        if (!success) {
          return formatToolResponse(result, '');
        }
        const m = result.output.match(/Parameter:\s*(.+)\r?\nValue:\s*(.+)/);
        // Array/struct parameters carry their data in sub-elements; show them.
        const subs = result.output.match(/SubElements:[\s\S]*?(?=SCRIPT_SUCCESS)/);
        const scalar = m ? `${m[1].trim()} = ${m[2].trim()}` : result.output;
        return { content: [{ type: 'text' as const, text: subs ? `${scalar}\n${subs[0].trimEnd()}` : scalar }], isError: false };
      }
    )

  addTool(
      'set_device_parameter',
      "Writes a device parameter's value (offline, in the project) and saves. Find the parameter by name or id (see list_device_parameters). Array/struct parameters: pass value as '[v0, v1, ...]' to write all elements, or set elementIndex to write one. Takes effect on the PLC after the next download.",
      {
        projectFilePath: z.string().describe("Path to the project file."),
        devicePath: z.string().optional().describe("Tree path of the device. Omit for the first device."),
        parameterName: z.string().optional().describe("Parameter name (matches name or visible_name)."),
        parameterId: z.number().int().optional().describe("Parameter id."),
        value: z.string().describe("New value (string form, e.g. '1', 'true', '230'; or '[1, 2, 3]' for a whole array parameter)."),
        elementIndex: z.number().int().min(0).optional().describe("For array/struct parameters: write only this sub-element (0-based). Omit for scalar parameters or whole-array writes."),
      },
      async (args: { projectFilePath: string; devicePath?: string; parameterName?: string; parameterId?: number; value: string; elementIndex?: number }) => {
        const escaped = resolvePath(args.projectFilePath, workspaceDir);
        if (!args.parameterName && args.parameterId === undefined) {
          return { content: [{ type: 'text' as const, text: 'Error: provide parameterName or parameterId.' }], isError: true };
        }
        const script = scriptManager.prepareScriptWithHelpers(
          'set_device_parameter',
          {
            PROJECT_FILE_PATH: escaped,
            DEVICE_PATH: args.devicePath ? sanitizePouPath(args.devicePath) : '',
            PARAM_NAME: pyStringLiteral(args.parameterName ?? ''),
            PARAM_ID: args.parameterId !== undefined ? String(args.parameterId) : '',
            NEW_VALUE: pyStringLiteral(args.value),
            GET_ONLY: 'False',
            ELEMENT_INDEX: args.elementIndex !== undefined ? String(args.elementIndex) : '',
          },
          DEVICE_HELPERS
        );
        const result = await executor.executeScript(script, 60_000);
        return await formatModifyingResponse(
          result,
          `Device parameter ${args.parameterName ?? args.parameterId}${args.elementIndex !== undefined ? `[${args.elementIndex}]` : ''} set to '${args.value}'. Project saved.`,
          escaped,
          mirrorCtx
        );
      }
    )

  addTool(
      'export_io_mappings_csv',
      "Exports a device's IO variable mappings to a CSV file (device.export_io_mappings_as_csv) — the standard way to review/edit IO mapping in bulk. Read-only on the project.",
      {
        projectFilePath: z.string().describe("Path to the project file."),
        csvPath: z.string().describe("Absolute path to write the CSV to."),
        devicePath: z.string().optional().describe("Tree path of the device. Omit for the first device."),
      },
      async (args: { projectFilePath: string; csvPath: string; devicePath?: string }) => {
        const escaped = resolvePath(args.projectFilePath, workspaceDir);
        const escCsv = resolvePath(args.csvPath, workspaceDir);
        const uncErr = uncPathError(escCsv);
        if (uncErr) {
          return { content: [{ type: 'text' as const, text: uncErr }], isError: true };
        }
        const script = scriptManager.prepareScriptWithHelpers(
          'io_mappings_csv',
          {
            PROJECT_FILE_PATH: escaped,
            DEVICE_PATH: args.devicePath ? sanitizePouPath(args.devicePath) : '',
            CSV_PATH: escCsv,
            DIRECTION: 'export',
          },
          DEVICE_HELPERS
        );
        const result = await executor.executeScript(script, 60_000);
        return formatToolResponse(result, `IO mappings exported to: ${escCsv}`);
      }
    )

  addTool(
      'import_io_mappings_csv',
      "Imports a device's IO variable mappings from a CSV file (device.import_io_mappings_from_csv) and saves. Usually a round-trip partner of export_io_mappings_csv.",
      {
        projectFilePath: z.string().describe("Path to the project file."),
        csvPath: z.string().describe("Absolute path of the CSV to import."),
        devicePath: z.string().optional().describe("Tree path of the device. Omit for the first device."),
      },
      async (args: { projectFilePath: string; csvPath: string; devicePath?: string }) => {
        const escaped = resolvePath(args.projectFilePath, workspaceDir);
        const escCsv = resolvePath(args.csvPath, workspaceDir);
        const script = scriptManager.prepareScriptWithHelpers(
          'io_mappings_csv',
          {
            PROJECT_FILE_PATH: escaped,
            DEVICE_PATH: args.devicePath ? sanitizePouPath(args.devicePath) : '',
            CSV_PATH: escCsv,
            DIRECTION: 'import',
          },
          DEVICE_HELPERS
        );
        const result = await executor.executeScript(script, 60_000);
        return await formatModifyingResponse(result, `IO mappings imported from: ${escCsv}. Project saved.`, escaped, mirrorCtx);
      }
    )

  addTool(
      'set_device_state',
      "Changes a device's state in the project and saves: 'enable'/'disable' (included in download or not) or 'simulation_on'/'simulation_off' (device runs in simulation mode).",
      {
        projectFilePath: z.string().describe("Path to the project file."),
        action: z.enum(['enable', 'disable', 'simulation_on', 'simulation_off']).describe("State change to apply."),
        devicePath: z.string().optional().describe("Tree path of the device. Omit for the first device."),
      },
      async (args: { projectFilePath: string; action: 'enable' | 'disable' | 'simulation_on' | 'simulation_off'; devicePath?: string }) => {
        const escaped = resolvePath(args.projectFilePath, workspaceDir);
        const script = scriptManager.prepareScriptWithHelpers(
          'set_device_state',
          {
            PROJECT_FILE_PATH: escaped,
            DEVICE_PATH: args.devicePath ? sanitizePouPath(args.devicePath) : '',
            ACTION: args.action,
          },
          DEVICE_HELPERS
        );
        const result = await executor.executeScript(script);
        return await formatModifyingResponse(result, `Device state changed: ${args.action}. Project saved.`, escaped, mirrorCtx);
      }
    )

  addTool(
      'get_device_identification',
      "Reads a device's identification (type/id/version from the device description) plus device_name, address, enabled and simulation state. Read-only.",
      {
        projectFilePath: z.string().describe("Path to the project file."),
        devicePath: z.string().optional().describe("Tree path of the device. Omit for the first device."),
      },
      async (args: { projectFilePath: string; devicePath?: string }) => {
        const escaped = resolvePath(args.projectFilePath, workspaceDir);
        const script = scriptManager.prepareScriptWithHelpers(
          'get_device_identification',
          { PROJECT_FILE_PATH: escaped, DEVICE_PATH: args.devicePath ? sanitizePouPath(args.devicePath) : '' },
          DEVICE_HELPERS
        );
        const result = await executor.executeScript(script);
        const success = result.success && result.output.includes('SCRIPT_SUCCESS');
        if (!success) {
          return formatToolResponse(result, '');
        }
        const text = extractMarkerText(result.output, '### DEVICE_ID_START ###', '### DEVICE_ID_END ###');
        return { content: [{ type: 'text' as const, text }], isError: false };
      }
    )

  addTool(
      'configure_task',
      "Sets properties on an existing task and saves: kind (cyclic/freewheeling/event/external_event/status), priority (0-31), interval + intervalUnit (for cyclic/external_event), event POU (for event kind), watchdog (enabled, time + unit, sensitivity) and core binding. Only provided fields change. Use list_tasks to inspect.",
      {
        projectFilePath: z.string().describe("Path to the project file."),
        applicationPath: z.string().optional().describe(APP_PATH_DESC),
        taskName: z.string().describe("Name of the task to configure."),
        kind: z.enum(['cyclic', 'freewheeling', 'event', 'external_event', 'status']).optional().describe("Task kind (KindOfTask)."),
        priority: z.string().optional().describe("Task priority, e.g. '1' (0 = highest)."),
        interval: z.string().optional().describe("Cycle interval value, e.g. 't#20ms' or '20' (depends on unit)."),
        intervalUnit: z.string().optional().describe("Interval unit, e.g. 'ms' or 'us'."),
        event: z.string().optional().describe("Event to trigger the task (for kind=event)."),
        watchdogEnabled: z.boolean().optional().describe("Enable or disable the task watchdog."),
        watchdogTime: z.string().optional().describe("Watchdog time value, e.g. '100' (unit from watchdogTimeUnit) or 't#100ms'."),
        watchdogTimeUnit: z.string().optional().describe("Watchdog time unit, e.g. 'ms' or 'us'."),
        watchdogSensitivity: z.string().optional().describe("Watchdog sensitivity: consecutive overruns before the watchdog fires, e.g. '1'."),
        coreBinding: z.number().int().optional().describe("Core binding for multicore targets (CODESYS uses negative values for 'not bound' / 'any core')."),
      },
      async (args: { applicationPath?: string; projectFilePath: string; taskName: string; kind?: string; priority?: string; interval?: string; intervalUnit?: string; event?: string; watchdogEnabled?: boolean; watchdogTime?: string; watchdogTimeUnit?: string; watchdogSensitivity?: string; coreBinding?: number }) => {
        const escaped = resolvePath(args.projectFilePath, workspaceDir);
        if (!args.kind && !args.priority && !args.interval && !args.intervalUnit && !args.event
            && args.watchdogEnabled === undefined && args.watchdogTime === undefined
            && args.watchdogTimeUnit === undefined && args.watchdogSensitivity === undefined
            && args.coreBinding === undefined) {
          return { content: [{ type: 'text' as const, text: 'Error: provide at least one property to configure.' }], isError: true };
        }
        const script = scriptManager.prepareScriptWithHelpers(
          'configure_task',
          {
            PROJECT_FILE_PATH: escaped, APPLICATION_PATH: appPathLiteral(args.applicationPath),
            TASK_NAME: args.taskName.trim(),
            KIND: args.kind ?? '',
            PRIORITY: args.priority ?? '',
            INTERVAL: args.interval ?? '',
            INTERVAL_UNIT: args.intervalUnit ?? '',
            EVENT: pyStringLiteral(args.event ?? ''),
            WATCHDOG_ENABLED: pyOptBool(args.watchdogEnabled),
            WATCHDOG_TIME: pyOptString(args.watchdogTime),
            WATCHDOG_TIME_UNIT: pyOptString(args.watchdogTimeUnit),
            WATCHDOG_SENSITIVITY: pyOptString(args.watchdogSensitivity),
            CORE_BINDING: args.coreBinding === undefined ? 'None' : String(Math.trunc(args.coreBinding)),
          },
          ['ensure_project_open', 'select_application']
        );
        const result = await executor.executeScript(script);
        return await formatModifyingResponse(result, `Task '${args.taskName}' configured. Project saved.`, escaped, mirrorCtx);
      }
    )

  addTool(
      'compare_projects',
      "Compares the project with another .project file (project.compare_to) and lists every added, deleted, changed, moved or renamed object. The other project is opened read-only as a non-primary project (NoUpdates, never saved) and closed again. Useful for a vessel variant against its baseline, or a release against the previous one. Read-only.",
      {
        projectFilePath: z.string().describe("Path to the project file (left side, becomes the primary project)."),
        otherProjectFilePath: z.string().describe("Path to the .project to compare against (right side). Must be the same CODESYS version."),
        ignoreWhitespace: z.boolean().optional().describe("Ignore whitespace differences. Default true."),
        ignoreComments: z.boolean().optional().describe("Ignore comment differences. Default false."),
        ignoreProperties: z.boolean().optional().describe("Ignore object property differences. Default false."),
        splitRenames: z.boolean().optional().describe("Report a rename as a delete plus an add. Default false."),
        maxEntries: z.number().int().optional().describe("Maximum changed objects to list (0 = all). Default 500."),
      },
      async (args: { projectFilePath: string; otherProjectFilePath: string; ignoreWhitespace?: boolean; ignoreComments?: boolean; ignoreProperties?: boolean; splitRenames?: boolean; maxEntries?: number }) => {
        const escaped = resolvePath(args.projectFilePath, workspaceDir);
        const escOther = resolvePath(args.otherProjectFilePath, workspaceDir);
        for (const p of [escaped, escOther]) {
          const uncErr = uncPathError(p);
          if (uncErr) return { content: [{ type: 'text' as const, text: uncErr }], isError: true };
          const pin = enforceVersionPin(p, { saves: false, profileName: cur().spec.profileName });
          if (pin.error) return pin.error;
        }
        const script = scriptManager.prepareScriptWithHelpers(
          'compare_projects',
          {
            PROJECT_FILE_PATH: escaped,
            OTHER_PROJECT_PATH: escOther,
            IGNORE_WHITESPACE: pyBool(args.ignoreWhitespace ?? true),
            IGNORE_COMMENTS: pyBool(args.ignoreComments ?? false),
            IGNORE_PROPERTIES: pyBool(args.ignoreProperties ?? false),
            SPLIT_RENAMES: pyBool(args.splitRenames ?? false),
            MAX_ENTRIES: String(Math.max(0, Math.trunc(args.maxEntries ?? 500))),
          },
          ['ensure_project_open']
        );
        const result = await executor.executeScript(script, 300_000);
        return markerResponse(result, '### COMPARE_START ###', '### COMPARE_END ###', 'No differences.');
      }
    )

  addTool(
      'get_plc_settings',
      "Reads the device's PLC settings tab (device.driver_info): bus cycle task, update IOs while in stop, behaviour for outputs on stop, always update variables, force variables for IO mapping, diagnosis, IO warnings as errors. Omit devicePath for the PLC device. Read-only.",
      {
        projectFilePath: z.string().describe("Path to the project file."),
        devicePath: z.string().optional().describe("Tree path of the device. Omit for the device of the active application."),
      },
      async (args: { projectFilePath: string; devicePath?: string }) => {
        const escaped = resolvePath(args.projectFilePath, workspaceDir);
        const pin = enforceVersionPin(escaped, { saves: false, profileName: cur().spec.profileName });
        if (pin.error) return pin.error;
        const script = scriptManager.prepareScriptWithHelpers(
          'plc_settings',
          {
            ...plcSettingsParams(escaped, args.devicePath),
            APPLY: 'False', BUS_CYCLE_TASK: 'None', UPDATE_IOS_WHILE_IN_STOP: 'None', OUTPUTS_ON_STOP: '',
            STOP_RESET_PROGRAM: 'None', ALWAYS_UPDATE_VARIABLES: '', GENERATE_FORCE_VARIABLES: 'None',
            ENABLE_DIAGNOSIS: 'None', IO_WARNINGS_AS_ERRORS: 'None',
          },
          PLC_SETTINGS_HELPERS
        );
        const result = await executor.executeScript(script);
        return markerResponse(result, '### PLC_SETTINGS_START ###', '### PLC_SETTINGS_END ###', '');
      }
    )

  addTool(
      'set_plc_settings',
      "Sets fields of the device's PLC settings tab (device.driver_info) and saves. Only provided fields change. outputsOnStop decides what the outputs do when the application stops (keep current values, set to default, or run a program) - check it with the electrical design before changing it on a vessel.",
      {
        projectFilePath: z.string().describe("Path to the project file."),
        devicePath: z.string().optional().describe("Tree path of the device. Omit for the device of the active application."),
        busCycleTask: z.string().optional().describe("Bus cycle task name; empty string = unspecified (CODESYS picks the task with the shortest cycle)."),
        updateIosWhileInStop: z.boolean().optional().describe("Keep updating the IOs while the application is stopped."),
        outputsOnStop: z.enum(['keep', 'default', 'program']).optional().describe("Behaviour for outputs on stop: keep current values, set to default values, or execute stopResetProgram."),
        stopResetProgram: z.string().optional().describe("Program called on stop when outputsOnStop=program."),
        alwaysUpdateVariables: z.enum(['disabled', 'only_if_unused', 'always']).optional().describe("Always update variables: disabled, enabled 1 (only if not used in a task), enabled 2 (always in bus cycle task)."),
        generateForceVariables: z.boolean().optional().describe("Generate force variables for IO mapping."),
        enableDiagnosis: z.boolean().optional().describe("Enable diagnosis for devices."),
        ioWarningsAsErrors: z.boolean().optional().describe("Show IO warnings as errors."),
      },
      async (args: { projectFilePath: string; devicePath?: string; busCycleTask?: string; updateIosWhileInStop?: boolean; outputsOnStop?: string; stopResetProgram?: string; alwaysUpdateVariables?: string; generateForceVariables?: boolean; enableDiagnosis?: boolean; ioWarningsAsErrors?: boolean }) => {
        const escaped = resolvePath(args.projectFilePath, workspaceDir);
        const given = [args.busCycleTask, args.updateIosWhileInStop, args.outputsOnStop, args.stopResetProgram,
          args.alwaysUpdateVariables, args.generateForceVariables, args.enableDiagnosis, args.ioWarningsAsErrors];
        if (given.every((v) => v === undefined)) {
          return { content: [{ type: 'text' as const, text: 'Error: provide at least one setting to change.' }], isError: true };
        }
        const pin = enforceVersionPin(escaped, { saves: true, profileName: cur().spec.profileName });
        if (pin.error) return pin.error;
        const script = scriptManager.prepareScriptWithHelpers(
          'plc_settings',
          {
            ...plcSettingsParams(escaped, args.devicePath),
            APPLY: 'True',
            UPDATE_IOS_WHILE_IN_STOP: pyOptBool(args.updateIosWhileInStop),
            OUTPUTS_ON_STOP: args.outputsOnStop ?? '',
            ALWAYS_UPDATE_VARIABLES: args.alwaysUpdateVariables ?? '',
            GENERATE_FORCE_VARIABLES: pyOptBool(args.generateForceVariables),
            ENABLE_DIAGNOSIS: pyOptBool(args.enableDiagnosis),
            IO_WARNINGS_AS_ERRORS: pyOptBool(args.ioWarningsAsErrors),
            BUS_CYCLE_TASK: pyOptString(args.busCycleTask),
            STOP_RESET_PROGRAM: pyOptString(args.stopResetProgram),
          },
          PLC_SETTINGS_HELPERS
        );
        const result = await executor.executeScript(script);
        const success = result.success && result.output.includes('SCRIPT_SUCCESS');
        if (!success) return formatToolResponse(result, '');
        const body = extractMarkerText(result.output, '### PLC_SETTINGS_START ###', '### PLC_SETTINGS_END ###');
        return await formatModifyingResponse(result, `${pin.warning}PLC settings saved.\n${body}`, escaped, mirrorCtx);
      }
    )

  addTool(
      'get_text_lines',
      "Reads numbered lines of an object's declaration or implementation (1-based, as in the CODESYS editor). Use before edit_text_lines to get exact line numbers and text for its expect guard. Read-only.",
      {
        projectFilePath: z.string().describe("Path to the project file."),
        objectPath: z.string().describe("Path of the object (e.g. 'Application/Main' or 'Application/Main/RCFb')."),
        part: TEXT_PART.optional().describe("Which text: 'implementation' (default) or 'declaration'."),
        startLine: z.number().int().optional().describe("First line to return, 1-based. Default 1."),
        lineCount: z.number().int().optional().describe("Number of lines to return; 0 or omitted = to the end."),
      },
      async (args: { projectFilePath: string; objectPath: string; part?: string; startLine?: number; lineCount?: number }) => {
        const escaped = resolvePath(args.projectFilePath, workspaceDir);
        const pin = enforceVersionPin(escaped, { saves: false, profileName: cur().spec.profileName });
        if (pin.error) return pin.error;
        const script = scriptManager.prepareScriptWithHelpers(
          'text_lines',
          {
            PROJECT_FILE_PATH: escaped,
            OBJECT_PATH: sanitizePouPath(args.objectPath),
            PART: args.part ?? 'implementation',
            MODE: 'get',
            START_LINE: String(Math.max(1, Math.trunc(args.startLine ?? 1))),
            LINE_COUNT: String(Math.max(0, Math.trunc(args.lineCount ?? 0))),
            SAVE: 'False',
            OPS: '[]',
          },
          ['ensure_project_open', 'find_object_by_path']
        );
        const result = await executor.executeScript(script);
        return markerResponse(result, '### LINES_START ###', '### LINES_END ###', '(empty)');
      }
    )

  addTool(
      'edit_text_lines',
      "Edits an object's declaration or implementation by line number instead of replacing the whole text: insert before a line, replace lines, delete lines. Line numbers are 1-based and refer to the text BEFORE the call. Replace/delete ranges may not overlap, and an insert may not fall inside one (inserting at a range's first line puts the new lines in front of it); several inserts at one line keep their given order. Give 'expect' (the current text of the affected lines) to refuse the edit if the code changed meanwhile - every expect is checked before anything is written. Saves the project.",
      {
        projectFilePath: z.string().describe("Path to the project file."),
        objectPath: z.string().describe("Path of the object (e.g. 'Application/Main/RCFb')."),
        part: TEXT_PART.optional().describe("Which text: 'implementation' (default) or 'declaration'."),
        operations: z.array(z.object({
          op: z.enum(['insert', 'replace', 'delete']).describe("insert: new lines before 'line' (line = last+1 appends); replace: replace 'count' lines from 'line' with 'text'; delete: remove 'count' lines from 'line'."),
          line: z.number().int().describe("1-based line number in the current text."),
          count: z.number().int().optional().describe("replace/delete: number of lines. Default 1."),
          text: z.string().optional().describe("insert/replace: new text, may span several lines (\\n)."),
          expect: z.string().optional().describe("replace/delete only (refused on insert): the current text of those lines (joined with \\n). Mismatch aborts the call."),
        })).min(1).describe("Line operations."),
      },
      async (args: { projectFilePath: string; objectPath: string; part?: string; operations: TextLineOp[] }) => {
        const escaped = resolvePath(args.projectFilePath, workspaceDir);
        for (const [i, o] of args.operations.entries()) {
          if ((o.op === 'insert' || o.op === 'replace') && o.text === undefined) {
            return { content: [{ type: 'text' as const, text: `Error: operation ${i + 1} (${o.op}) needs 'text'.` }], isError: true };
          }
        }
        // Same reserved-identifier gate as set_pou_code, on the text the edit brings in.
        const reservedWarnings = findReservedIecIdentifiersInOps(args.part, args.operations);
        if (reservedWarnings.length > 0) {
          return {
            content: [{
              type: 'text' as const,
              text: `Refused: the new declaration text contains IEC reserved identifier(s). Project NOT modified. Fix and retry.\n\n  - ${reservedWarnings.join('\n  - ')}`,
            }],
            isError: true,
          };
        }
        const pin = enforceVersionPin(escaped, { saves: true, profileName: cur().spec.profileName });
        if (pin.error) return pin.error;
        const script = scriptManager.prepareScriptWithHelpers(
          'text_lines',
          {
            PROJECT_FILE_PATH: escaped,
            OBJECT_PATH: sanitizePouPath(args.objectPath),
            PART: args.part ?? 'implementation',
            MODE: 'edit',
            START_LINE: '1',
            LINE_COUNT: '0',
            SAVE: 'True',
            // Last: caller text must not be scanned for later placeholders.
            OPS: pyTextLineOps(args.operations),
          },
          ['ensure_project_open', 'find_object_by_path']
        );
        const flushNote = await maybeFlushEditorViews();
        const result = await executor.executeScript(script);
        const m = result.output.match(/Lines:\s*(\d+)\s*->\s*(\d+)/);
        return await formatModifyingResponse(
          result,
          `${pin.warning}${flushNote}${args.operations.length} line operation(s) applied to ${args.objectPath} (${args.part ?? 'implementation'})${m ? `, ${m[1]} -> ${m[2]} lines` : ''}. Project saved.`,
          escaped,
          mirrorCtx
        );
      }
    )

  addTool(
      'get_build_properties',
      "Reads an object's build properties: exclude from build, link always, external, enable system call, compiler defines (n/a where a property does not apply to that object type). Read-only.",
      {
        projectFilePath: z.string().describe("Path to the project file."),
        objectPath: z.string().describe("Path of the object (e.g. 'Application/GVL_TUI')."),
      },
      async (args: { projectFilePath: string; objectPath: string }) => {
        const escaped = resolvePath(args.projectFilePath, workspaceDir);
        const pin = enforceVersionPin(escaped, { saves: false, profileName: cur().spec.profileName });
        if (pin.error) return pin.error;
        const script = scriptManager.prepareScriptWithHelpers(
          'build_properties',
          {
            ...buildPropParams(escaped, args.objectPath),
            APPLY: 'False', EXCLUDE_FROM_BUILD: 'None', LINK_ALWAYS: 'None', EXTERNAL: 'None',
            ENABLE_SYSTEM_CALL: 'None', COMPILER_DEFINES: 'None',
          },
          ['ensure_project_open', 'find_object_by_path']
        );
        const result = await executor.executeScript(script);
        return markerResponse(result, '### BUILD_PROPERTIES_START ###', '### BUILD_PROPERTIES_END ###', '');
      }
    )

  addTool(
      'set_build_properties',
      "Sets an object's build properties (link always, external, enable system call, compiler defines, exclude from build) and saves. Only provided fields change; a property that does not apply to the object is refused. Link always keeps an object in the build when it is only reached through the symbol configuration / OPC UA.",
      {
        projectFilePath: z.string().describe("Path to the project file."),
        objectPath: z.string().describe("Path of the object."),
        excludeFromBuild: z.boolean().optional().describe("Exclude from build."),
        linkAlways: z.boolean().optional().describe("Always link the object into the application."),
        external: z.boolean().optional().describe("External implementation (provided by the runtime)."),
        enableSystemCall: z.boolean().optional().describe("Enable system call."),
        compilerDefines: z.string().optional().describe("Compiler defines for this object, comma separated."),
      },
      async (args: { projectFilePath: string; objectPath: string; excludeFromBuild?: boolean; linkAlways?: boolean; external?: boolean; enableSystemCall?: boolean; compilerDefines?: string }) => {
        const escaped = resolvePath(args.projectFilePath, workspaceDir);
        if ([args.excludeFromBuild, args.linkAlways, args.external, args.enableSystemCall, args.compilerDefines].every((v) => v === undefined)) {
          return { content: [{ type: 'text' as const, text: 'Error: provide at least one property to set.' }], isError: true };
        }
        const pin = enforceVersionPin(escaped, { saves: true, profileName: cur().spec.profileName });
        if (pin.error) return pin.error;
        const script = scriptManager.prepareScriptWithHelpers(
          'build_properties',
          {
            ...buildPropParams(escaped, args.objectPath),
            APPLY: 'True',
            EXCLUDE_FROM_BUILD: pyOptBool(args.excludeFromBuild),
            LINK_ALWAYS: pyOptBool(args.linkAlways),
            EXTERNAL: pyOptBool(args.external),
            ENABLE_SYSTEM_CALL: pyOptBool(args.enableSystemCall),
            COMPILER_DEFINES: pyOptString(args.compilerDefines),
          },
          ['ensure_project_open', 'find_object_by_path']
        );
        const result = await executor.executeScript(script);
        const success = result.success && result.output.includes('SCRIPT_SUCCESS');
        if (!success) return formatToolResponse(result, '');
        const body = extractMarkerText(result.output, '### BUILD_PROPERTIES_START ###', '### BUILD_PROPERTIES_END ###');
        return await formatModifyingResponse(result, `${pin.warning}Build properties saved.\n${body}`, escaped, mirrorCtx);
      }
    )

  addTool(
      'open_project_archive',
      "Extracts a .projectarchive into targetDirectory and opens it as the primary project (projects.open_archive). Always opens with VersionUpdateFlags.NoUpdates, so libraries, devices and the compiler version stay as archived. Refuses when the currently open project has unsaved changes. An archive from a different CODESYS version can still trigger the IDE's profile dialog: open it on the matching install.",
      {
        archiveFilePath: z.string().describe("Path to the .projectarchive."),
        targetDirectory: z.string().describe("Directory to extract into; the project is <targetDirectory>/<archive name>.project."),
        overwrite: z.boolean().optional().describe("Overwrite an existing extracted project. Default false."),
      },
      async (args: { archiveFilePath: string; targetDirectory: string; overwrite?: boolean }) => {
        const escArchive = resolvePath(args.archiveFilePath, workspaceDir);
        // No trailing separator: it would escape the closing quote of r"...".
        const escTarget = resolvePath(args.targetDirectory, workspaceDir).replace(/[\\/]+$/, '').replace(/^([A-Za-z]:)$/, '$1\\.');
        const uncErr = uncPathError(escTarget);
        if (uncErr) return { content: [{ type: 'text' as const, text: uncErr }], isError: true };
        const script = scriptManager.prepareScript('open_project_archive', {
          ARCHIVE_PATH: escArchive,
          TARGET_DIR: escTarget,
          OVERWRITE: pyBool(args.overwrite ?? false),
        });
        const result = await executor.executeScript(script, PROJECT_LOAD_TIMEOUT_MS);
        const m = result.output.match(/Project:\s*(.+)/);
        return formatToolResponse(result, `Archive opened: ${m ? m[1].trim() : escTarget}`);
      }
    )

  addTool(
      'install_device_description',
      "Installs a device description (.devdesc.xml or another format the Device Repository accepts) or a vendor description into the local CODESYS device repository (device_repository.import_device / import_vendor_description). This changes the CODESYS installation, not a project.",
      {
        filePath: z.string().describe("Path to the description file."),
        kind: z.enum(['device', 'vendor']).optional().describe("device (default) or vendor description."),
        repositorySource: z.string().optional().describe("Repository source name. Default: the first source (System Repository)."),
      },
      async (args: { filePath: string; kind?: string; repositorySource?: string }) => {
        const action = args.kind === 'vendor' ? 'install_vendor' : 'install_device';
        const script = scriptManager.prepareScript('device_description', devDescParams(action, args));
        const result = await executor.executeScript(script, 120_000);
        return formatToolResponse(result, result.output.split('\n').filter((l) => /^(Source|Imported|Device):/.test(l.trim())).join('\n') || 'Description installed.');
      }
    )

  addTool(
      'find_device_description',
      "Checks whether a device (type, id, version as in get_device_identification) is installed in the local device repository. Read-only.",
      {
        deviceType: z.number().int().describe("Device type number."),
        deviceId: z.string().describe("Device id string."),
        deviceVersion: z.string().describe("Device version string."),
      },
      async (args: { deviceType: number; deviceId: string; deviceVersion: string }) => {
        const script = scriptManager.prepareScript('device_description', devDescParams('find_device', args));
        const result = await executor.executeScript(script);
        return formatToolResponse(result, result.output.split('\n').filter((l) => /^(Installed|Device):/.test(l.trim())).join('\n'));
      }
    )

  addTool(
      'remove_device_description',
      "Removes a device (type, id, version) from the local CODESYS device repository (device_repository.remove_device). Projects that use the device can no longer resolve it. This changes the CODESYS installation, not a project.",
      {
        deviceType: z.number().int().describe("Device type number."),
        deviceId: z.string().describe("Device id string."),
        deviceVersion: z.string().describe("Device version string."),
        repositorySource: z.string().optional().describe("Repository source name. Default: the first source."),
      },
      async (args: { deviceType: number; deviceId: string; deviceVersion: string; repositorySource?: string }) => {
        const script = scriptManager.prepareScript('device_description', devDescParams('remove_device', args));
        const result = await executor.executeScript(script, 120_000);
        return formatToolResponse(result, result.output.split('\n').filter((l) => /^Removed:/.test(l.trim())).join('\n') || 'Device description removed.');
      }
    )

  addTool(
      'plug_device',
      "Plugs a device into a slot (device.plug) and saves. Slots exist only where the parent's device description defines them; empty slots all show as '<Empty>', so the slot is given as parent + 1-based position. K-Bus modules and other free child lists are not slots: use add_device. Get type/id/version from get_device_identification or find_device_description.",
      {
        projectFilePath: z.string().describe("Path to the project file."),
        parentPath: z.string().describe("Tree path of the device that holds the slots."),
        slotIndex: z.number().int().describe("1-based position of the slot under parentPath."),
        name: z.string().describe("Name for the plugged device."),
        deviceType: z.number().int().describe("Device type number."),
        deviceId: z.string().describe("Device id string."),
        deviceVersion: z.string().describe("Device version string."),
        moduleId: z.string().optional().describe("Module id, for modular devices."),
      },
      async (args: { projectFilePath: string; parentPath: string; slotIndex: number; name: string; deviceType: number; deviceId: string; deviceVersion: string; moduleId?: string }) => {
        const escaped = resolvePath(args.projectFilePath, workspaceDir);
        const pin = enforceVersionPin(escaped, { saves: true, profileName: cur().spec.profileName });
        if (pin.error) return pin.error;
        const script = scriptManager.prepareScriptWithHelpers(
          'plug_device',
          {
            PROJECT_FILE_PATH: escaped,
            ACTION: 'plug',
            PARENT_PATH: sanitizePouPath(args.parentPath),
            SLOT_INDEX: String(Math.trunc(args.slotIndex)),
            DEVICE_PATH: '',
            NEW_NAME: args.name.replace(/["\\\r\n]/g, ''),
            DEVICE_TYPE: String(Math.trunc(args.deviceType)),
            DEVICE_ID: args.deviceId.replace(/["\\\r\n]/g, ''),
            DEVICE_VERSION: args.deviceVersion.replace(/["\\\r\n]/g, ''),
            MODULE_ID: args.moduleId ? pyStringLiteral(args.moduleId) : 'None',
          },
          ['ensure_project_open', 'find_object_by_path']
        );
        const result = await executor.executeScript(script);
        const after = result.output.match(/After:\s*(.+)/);
        return await formatModifyingResponse(result, `${pin.warning}Plugged '${args.name}' into ${args.parentPath} slot ${args.slotIndex}${after ? `: ${after[1].trim()}` : ''}. Project saved.`, escaped, mirrorCtx);
      }
    )

  addTool(
      'unplug_device',
      "Unplugs the device in a slot (device.unplug), leaving the slot empty, and saves. Its IO mapping is lost with it.",
      {
        projectFilePath: z.string().describe("Path to the project file."),
        devicePath: z.string().describe("Tree path of the device to unplug."),
      },
      async (args: { projectFilePath: string; devicePath: string }) => {
        const escaped = resolvePath(args.projectFilePath, workspaceDir);
        const pin = enforceVersionPin(escaped, { saves: true, profileName: cur().spec.profileName });
        if (pin.error) return pin.error;
        const script = scriptManager.prepareScriptWithHelpers(
          'plug_device',
          {
            PROJECT_FILE_PATH: escaped, ACTION: 'unplug', DEVICE_PATH: sanitizePouPath(args.devicePath),
            PARENT_PATH: '', SLOT_INDEX: '0', NEW_NAME: '', DEVICE_TYPE: '0', DEVICE_ID: '', DEVICE_VERSION: '', MODULE_ID: 'None',
          },
          ['ensure_project_open', 'find_object_by_path']
        );
        const result = await executor.executeScript(script);
        const before = result.output.match(/Before:\s*(.+)/);
        const after = result.output.match(/After:\s*(.+)/);
        return await formatModifyingResponse(result, `${pin.warning}Unplugged ${args.devicePath}${before ? ` (was ${before[1].trim()})` : ''}${after ? `; ${after[1].trim()}` : ''}. Project saved.`, escaped, mirrorCtx);
      }
    )

  addTool(
      'download_missing_libraries',
      "Asks the Library Manager to download libraries the project references but the local library repository lacks (libman.download_missing_libraries, from the CODESYS Store). Not available on every CODESYS version (SP19 has none).",
      {
        projectFilePath: z.string().describe("Path to the project file."),
      },
      async (args: { projectFilePath: string }) => {
        const escaped = resolvePath(args.projectFilePath, workspaceDir);
        const pin = enforceVersionPin(escaped, { saves: false, profileName: cur().spec.profileName });
        if (pin.error) return pin.error;
        const script = scriptManager.prepareScriptWithHelpers('library_reference', libRefParams(escaped, 'download'), ['ensure_project_open']);
        const result = await executor.executeScript(script, 600_000);
        const m = result.output.match(/Result:\s*(.+)/);
        return formatToolResponse(result, `Missing libraries download requested${m ? `: ${m[1].trim()}` : ''}.`);
      }
    )

  addTool(
      'get_library_reference',
      "Shows a library reference of the active application's Library Manager with its options (namespace, qualified only, optional, hide when referenced as dependency, publish symbols) and its library parameters (e.g. buffer sizes). Omit libraryName for all references. Read-only.",
      {
        projectFilePath: z.string().describe("Path to the project file."),
        libraryName: z.string().optional().describe("Reference name as list_project_libraries shows it, or its title before the first comma."),
      },
      async (args: { projectFilePath: string; libraryName?: string }) => {
        const escaped = resolvePath(args.projectFilePath, workspaceDir);
        const pin = enforceVersionPin(escaped, { saves: false, profileName: cur().spec.profileName });
        if (pin.error) return pin.error;
        const script = scriptManager.prepareScriptWithHelpers(
          'library_reference',
          { ...libRefParams(escaped, 'get'), LIB_NAME: (args.libraryName ?? '').replace(/["\\\r\n]/g, '') },
          ['ensure_project_open']
        );
        const result = await executor.executeScript(script);
        return markerResponse(result, '### LIBREF_START ###', '### LIBREF_END ###', '');
      }
    )

  addTool(
      'set_library_reference',
      "Changes a library reference in the active application's Library Manager and saves: one library parameter (paramName + paramValue) and/or the options namespace, qualifiedOnly, optional, hideWhenReferencedAsDependency, publishSymbolsInContainer. Only provided fields change.",
      {
        projectFilePath: z.string().describe("Path to the project file."),
        libraryName: z.string().describe("Reference name as list_project_libraries shows it, or its title before the first comma."),
        paramName: z.string().optional().describe("Library parameter to set (see get_library_reference)."),
        paramValue: z.string().optional().describe("New value for paramName, as IEC text (e.g. '100')."),
        qualifiedOnly: z.boolean().optional().describe("Require qualified access (Namespace.Name)."),
        optional: z.boolean().optional().describe("Optional reference (missing library is not an error)."),
        namespace: z.string().optional().describe("Namespace of the reference."),
        hideWhenReferencedAsDependency: z.boolean().optional().describe("Hide this library when the project is referenced as a library."),
        publishSymbolsInContainer: z.boolean().optional().describe("Publish all IEC symbols to the project as if this reference had been included there directly."),
      },
      async (args: { projectFilePath: string; libraryName: string; paramName?: string; paramValue?: string; qualifiedOnly?: boolean; optional?: boolean; namespace?: string; hideWhenReferencedAsDependency?: boolean; publishSymbolsInContainer?: boolean }) => {
        const escaped = resolvePath(args.projectFilePath, workspaceDir);
        if (args.paramName !== undefined && args.paramValue === undefined) {
          return { content: [{ type: 'text' as const, text: 'Error: paramValue is required with paramName.' }], isError: true };
        }
        const pin = enforceVersionPin(escaped, { saves: true, profileName: cur().spec.profileName });
        if (pin.error) return pin.error;
        const script = scriptManager.prepareScriptWithHelpers(
          'library_reference',
          // Spelled out instead of spreading libRefParams: a spread keeps its
          // keys' positions, and caller text (NAMESPACE, PARAM_VALUE) must be
          // substituted last so it is never scanned for later placeholders.
          {
            PROJECT_FILE_PATH: escaped,
            MODE: 'set',
            LIB_NAME: args.libraryName.replace(/["\\\r\n]/g, ''),
            PARAM_NAME: (args.paramName ?? '').replace(/["\\\r\n]/g, ''),
            QUALIFIED_ONLY: pyOptBool(args.qualifiedOnly),
            OPTIONAL: pyOptBool(args.optional),
            HIDE_WHEN_DEPENDENCY: pyOptBool(args.hideWhenReferencedAsDependency),
            PUBLISH_SYMBOLS: pyOptBool(args.publishSymbolsInContainer),
            NAMESPACE: pyOptString(args.namespace),
            PARAM_VALUE: pyOptString(args.paramValue),
          },
          ['ensure_project_open']
        );
        const result = await executor.executeScript(script);
        const success = result.success && result.output.includes('SCRIPT_SUCCESS');
        if (!success) return formatToolResponse(result, '');
        const body = extractMarkerText(result.output, '### LIBREF_START ###', '### LIBREF_END ###');
        return await formatModifyingResponse(result, `${pin.warning}Library reference saved.\n${body}`, escaped, mirrorCtx);
      }
    )

  addTool(
      'create_persistent_vars',
      "Creates a Persistent Vars object (create_persistentvars) and saves. Optional declarationCode replaces its declaration (VAR_GLOBAL PERSISTENT RETAIN ... END_VAR). Not available on every CODESYS version (SP19 has none).",
      {
        projectFilePath: z.string().describe("Path to the project file."),
        name: z.string().describe("Name of the object, e.g. 'PersistentVars'."),
        parentPath: z.string().optional().describe("Parent (application or folder). Omit for the active application."),
        declarationCode: z.string().optional().describe("Declaration text to apply."),
      },
      async (args: { projectFilePath: string; name: string; parentPath?: string; declarationCode?: string }) => createIecObject('persistentvars', args)
    )

  addTool(
      'create_interface',
      "Creates an OOP interface (create_interface) and saves. Optional baseInterfaces (comma separated) it EXTENDS, optional declarationCode for its declaration. Add methods/properties with create_method / create_property.",
      {
        projectFilePath: z.string().describe("Path to the project file."),
        name: z.string().describe("Interface name, e.g. 'I_Pump'."),
        parentPath: z.string().optional().describe("Parent (application or folder). Omit for the active application."),
        baseInterfaces: z.string().optional().describe("Interfaces it extends, comma separated."),
        declarationCode: z.string().optional().describe("Declaration text to apply."),
      },
      async (args: { projectFilePath: string; name: string; parentPath?: string; baseInterfaces?: string; declarationCode?: string }) => createIecObject('interface', args)
    )

  addTool(
      'create_action',
      "Creates an action (create_action, ST) under a program or function block and saves. Optional implementationCode sets its body.",
      {
        projectFilePath: z.string().describe("Path to the project file."),
        pouPath: z.string().describe("Path of the program / function block (e.g. 'Application/Main')."),
        name: z.string().describe("Action name."),
        implementationCode: z.string().optional().describe("Action body (ST)."),
      },
      async (args: { projectFilePath: string; pouPath: string; name: string; implementationCode?: string }) =>
        createIecObject('action', { projectFilePath: args.projectFilePath, name: args.name, parentPath: args.pouPath, implementationCode: args.implementationCode })
    )

  addTool(
      'list_project_users',
      "Lists the PROJECT user management's users and groups (project.user_management — access protection on the project file, distinct from device users). Read-only.",
      {
        projectFilePath: z.string().describe("Path to the project file."),
      },
      async (args: { projectFilePath: string }) => {
        const escaped = resolvePath(args.projectFilePath, workspaceDir);
        const script = scriptManager.prepareScriptWithHelpers(
          'list_project_users',
          { PROJECT_FILE_PATH: escaped },
          ['ensure_project_open']
        );
        const result = await executor.executeScript(script);
        const success = result.success && result.output.includes('SCRIPT_SUCCESS');
        if (!success) {
          return formatToolResponse(result, '');
        }
        const body = extractMarkerText(result.output, '### USERS_START ###', '### USERS_END ###');
        return { content: [{ type: 'text' as const, text: body || 'No project users or groups defined.' }], isError: false };
      }
    )

  addTool(
      'add_project_user',
      "Creates a user in the PROJECT user management (project access protection, not device users — for those use add_device_user). Optionally sets full name and password. Saves the project.",
      {
        projectFilePath: z.string().describe("Path to the project file."),
        userName: z.string().describe("Name for the new user (unique)."),
        fullName: z.string().optional().describe("Informative full name."),
        password: z.string().optional().describe("Initial password."),
        adminUser: z.string().optional().describe("User-management account to log in as before modifying. Default 'Owner'."),
        adminPassword: z.string().optional().describe("Password for adminUser. Default empty (the CODESYS default for Owner)."),
      },
      async (args: { projectFilePath: string; userName: string; fullName?: string; password?: string; adminUser?: string; adminPassword?: string }) => {
        const escaped = resolvePath(args.projectFilePath, workspaceDir);
        const script = scriptManager.prepareScriptWithHelpers(
          'add_project_user',
          {
            PROJECT_FILE_PATH: escaped,
            USER_NAME: args.userName.trim(),
            FULL_NAME: pyStringLiteral(args.fullName ?? ''),
            PASSWORD: pyStringLiteral(args.password ?? ''),
            ADMIN_USER: pyStringLiteral(args.adminUser ?? ''),
            ADMIN_PASSWORD: pyStringLiteral(args.adminPassword ?? ''),
          },
          ['ensure_project_open']
        );
        const result = await executor.executeScript(script);
        return await formatModifyingResponse(result, `Project user '${args.userName}' created. Project saved.`, escaped, mirrorCtx);
      }
    )

  addTool(
      'remove_project_user',
      "Removes a user from the PROJECT user management and saves. DESTRUCTIVE for that user's access — confirm with the user first if you did not just create it.",
      {
        projectFilePath: z.string().describe("Path to the project file."),
        userName: z.string().describe("Name (or id) of the user to remove."),
        adminUser: z.string().optional().describe("User-management account to log in as before modifying. Default 'Owner'."),
        adminPassword: z.string().optional().describe("Password for adminUser. Default empty (the CODESYS default for Owner)."),
      },
      async (args: { projectFilePath: string; userName: string; adminUser?: string; adminPassword?: string }) => {
        const escaped = resolvePath(args.projectFilePath, workspaceDir);
        const script = scriptManager.prepareScriptWithHelpers(
          'remove_project_user',
          {
            PROJECT_FILE_PATH: escaped,
            USER_NAME: args.userName.trim(),
            ADMIN_USER: pyStringLiteral(args.adminUser ?? ''),
            ADMIN_PASSWORD: pyStringLiteral(args.adminPassword ?? ''),
          },
          ['ensure_project_open']
        );
        const result = await executor.executeScript(script);
        return await formatModifyingResponse(result, `Project user '${args.userName}' removed. Project saved.`, escaped, mirrorCtx);
      }
    )

  addTool(
      'create_text_list',
      "Creates a Text List object (for visualization texts / translations) under the given parent (or project root) and saves. Fill it via import_text_list_file.",
      {
        projectFilePath: z.string().describe("Path to the project file."),
        name: z.string().describe("Name for the new text list."),
        parentPath: z.string().optional().describe("Parent path. Omit for project top level."),
      },
      async (args: { projectFilePath: string; name: string; parentPath?: string }) => {
        const escaped = resolvePath(args.projectFilePath, workspaceDir);
        const script = scriptManager.prepareScriptWithHelpers(
          'create_text_list',
          {
            PROJECT_FILE_PATH: escaped,
            LIST_NAME: args.name.trim(),
            PARENT_PATH: args.parentPath ? sanitizePouPath(args.parentPath) : '',
          },
          ['ensure_project_open', 'find_object_by_path']
        );
        const result = await executor.executeScript(script);
        return await formatModifyingResponse(result, `Text list '${args.name}' created. Project saved.`, escaped, mirrorCtx);
      }
    )

  addTool(
      'import_text_list_file',
      "Imports entries into an existing text list from a text-list export file (textlist.importfile — same format as the IDE's import/export dialog) and saves.",
      {
        projectFilePath: z.string().describe("Path to the project file."),
        textListPath: z.string().describe("Tree path of the text list object."),
        importFile: z.string().describe("Path of the text list file to import: tab-separated, header 'ID<TAB>Default<TAB><language>...' with at least one language column, then one row per text."),
      },
      async (args: { projectFilePath: string; textListPath: string; importFile: string }) => {
        const escaped = resolvePath(args.projectFilePath, workspaceDir);
        const escImport = resolvePath(args.importFile, workspaceDir);
        const script = scriptManager.prepareScriptWithHelpers(
          'import_text_list_file',
          {
            PROJECT_FILE_PATH: escaped,
            TEXTLIST_PATH: sanitizePouPath(args.textListPath),
            IMPORT_FILE: escImport,
          },
          ['ensure_project_open', 'find_object_by_path']
        );
        const result = await executor.executeScript(script);
        return await formatModifyingResponse(result, `Text list entries imported from: ${escImport}. Project saved.`, escaped, mirrorCtx);
      }
    )

  addTool(
      'create_image_pool',
      "Creates an Image Pool object (for visualization images) under the given parent (or project root) and saves.",
      {
        projectFilePath: z.string().describe("Path to the project file."),
        name: z.string().describe("Name for the new image pool."),
        parentPath: z.string().optional().describe("Parent path. Omit for project top level."),
      },
      async (args: { projectFilePath: string; name: string; parentPath?: string }) => {
        const escaped = resolvePath(args.projectFilePath, workspaceDir);
        const script = scriptManager.prepareScriptWithHelpers(
          'create_image_pool',
          {
            PROJECT_FILE_PATH: escaped,
            POOL_NAME: args.name.trim(),
            PARENT_PATH: args.parentPath ? sanitizePouPath(args.parentPath) : '',
          },
          ['ensure_project_open', 'find_object_by_path']
        );
        const result = await executor.executeScript(script);
        return await formatModifyingResponse(result, `Image pool '${args.name}' created. Project saved.`, escaped, mirrorCtx);
      }
    )

  addTool(
      'add_external_file',
      "Adds an external file to the project as an External File object (embed/link/link_and_embed) and saves. Useful for shipping docs, configs or certificates inside the .project.",
      {
        projectFilePath: z.string().describe("Path to the project file."),
        filePath: z.string().describe("Path of the file to add."),
        name: z.string().optional().describe("Object name. Omit to use the file's base name."),
        parentPath: z.string().optional().describe("Parent path. Omit for project top level."),
        referenceMode: z.enum(['embed', 'link', 'link_and_embed']).optional().describe("How the file is referenced. Default 'embed'."),
        autoUpdateMode: z.enum(['always', 'prompt', 'never']).optional().describe("How changes on the physical file propagate. Default 'never'."),
      },
      async (args: { projectFilePath: string; filePath: string; name?: string; parentPath?: string; referenceMode?: string; autoUpdateMode?: string }) => {
        const escaped = resolvePath(args.projectFilePath, workspaceDir);
        const escFile = resolvePath(args.filePath, workspaceDir);
        const script = scriptManager.prepareScriptWithHelpers(
          'add_external_file',
          {
            PROJECT_FILE_PATH: escaped,
            FILE_PATH: escFile,
            OBJECT_NAME: args.name ?? '',
            PARENT_PATH: args.parentPath ? sanitizePouPath(args.parentPath) : '',
            REFERENCE_MODE: args.referenceMode ?? 'embed',
            AUTO_UPDATE_MODE: args.autoUpdateMode ?? 'never',
          },
          ['ensure_project_open', 'find_object_by_path']
        );
        const result = await executor.executeScript(script);
        return await formatModifyingResponse(result, `External file added: ${escFile}. Project saved.`, escaped, mirrorCtx);
      }
    )

  addTool(
      'scan_network_devices',
      "Drive the gateway's Scan Network on the project's configured device. Returns the list of physical CODESYS targets currently visible to the gateway (device_name, type_name, vendor_name, address, device_id). Useful when the cached device address is stale and you need to find where the PLC actually is now. Set useCache=true to return the gateway's last scan result without re-scanning (cheap polling).",
      {
        projectFilePath: z.string().describe("Path to the project file."),
        applicationPath: z.string().optional().describe(APP_PATH_DESC),
        useCache: z.boolean().optional().describe("If true, return the gateway's cached scan result if available. Default false (live scan)."),
      },
      async (args: { applicationPath?: string; projectFilePath: string; useCache?: boolean }) => {
        const escaped = resolvePath(args.projectFilePath, workspaceDir);
        const script = scriptManager.prepareScriptWithHelpers(
          'scan_network_devices',
          { PROJECT_FILE_PATH: escaped, APPLICATION_PATH: appPathLiteral(args.applicationPath), USE_CACHE: args.useCache ? '1' : '0' },
          ['ensure_project_open', 'select_application', 'find_target_device']
        );
        const result = await executor.executeScript(script, 60_000);
        const success = result.success && result.output.includes('SCRIPT_SUCCESS');
        if (!success) {
          return formatToolResponse(result, '');
        }
        const json = extractMarkerJson(result.output, '### NETWORK_SCAN_START ###', '### NETWORK_SCAN_END ###');
        return { content: [{ type: 'text' as const, text: `Network scan for ${args.projectFilePath}:\n${json}` }], isError: false };
      }
    )

  addTool(
      'verify_device_reachable',
      "Pre-flight check for download/connect: scans the gateway and reports whether the project's cached device address actually matches a live target. Returns reachable=true if the cached address is in the scan results, false otherwise (with the full candidate list so the caller can rebind). The download_to_device tool runs this automatically; you only need to call it directly when you want to know the state without committing to a download.",
      {
        projectFilePath: z.string().describe("Path to the project file."),
        applicationPath: z.string().optional().describe(APP_PATH_DESC),
      },
      async (args: { applicationPath?: string; projectFilePath: string }) => {
        const escaped = resolvePath(args.projectFilePath, workspaceDir);
        const script = scriptManager.prepareScriptWithHelpers(
          'verify_device_reachable',
          { PROJECT_FILE_PATH: escaped, APPLICATION_PATH: appPathLiteral(args.applicationPath) },
          ['ensure_project_open', 'select_application', 'find_target_device']
        );
        const result = await executor.executeScript(script, 60_000);
        const success = result.success && result.output.includes('SCRIPT_SUCCESS');
        if (!success) {
          return formatToolResponse(result, '');
        }
        const json = extractMarkerJson(result.output, '### DEVICE_REACHABILITY_START ###', '### DEVICE_REACHABILITY_END ###');
        return { content: [{ type: 'text' as const, text: `Reachability for ${args.projectFilePath}:\n${json}` }], isError: false };
      }
    )

  addTool(
      'rebind_device_to_scan_result',
      "Re-bind the project's configured device to a fresh scan result (typically same PLC, new gateway address after reboot/DHCP). Match priority: (1) matchName (exact, case-insensitive); (2) matchDeviceId; (3) matchAddress (forced, no scan); (4) with no criteria, the PLC the device was bound to before (its scanned device name). It never binds to 'the only scan result': on an office or vessel network that can be any PLC, so without criteria and no previous binding it refuses and lists the candidates. A project with no gateway yet uses the local gateway. If multiple ambiguous matches exist, refuses and returns the candidate list. On success, calls device.set_gateway_and_address() and saves the project.",
      {
        projectFilePath: z.string().describe("Path to the project file."),
        applicationPath: z.string().optional().describe(APP_PATH_DESC),
        matchName: z.string().optional().describe("Match by device_name from the scan (exact, case-insensitive). E.g. 'my-plc'."),
        matchDeviceId: z.string().optional().describe("Match by device_id from the scan."),
        matchAddress: z.string().optional().describe("Force a specific address. Either a router address (e.g. '0301.3053') or an IP-form address 'ip[:port]' (e.g. '127.0.0.1:11740' for an SSH-tunnelled PLC) -- IP form binds via set_gateway_and_ip_address, no UDP discovery needed. Skips the scan step entirely."),
      },
      async (args: { applicationPath?: string; projectFilePath: string; matchName?: string; matchDeviceId?: string; matchAddress?: string }) => {
        const escaped = resolvePath(args.projectFilePath, workspaceDir);
        const script = scriptManager.prepareScriptWithHelpers(
          'rebind_device_to_scan',
          {
            PROJECT_FILE_PATH: escaped, APPLICATION_PATH: appPathLiteral(args.applicationPath),
            MATCH_NAME: args.matchName ?? '',
            MATCH_DEVICE_ID: args.matchDeviceId ?? '',
            MATCH_ADDRESS: args.matchAddress ?? '',
          },
          ['ensure_project_open', 'select_application', 'find_target_device']
        );
        const result = await executor.executeScript(script, 60_000);
        const success = result.success && result.output.includes('SCRIPT_SUCCESS');
        if (!success) {
          return formatToolResponse(result, '');
        }
        const json = extractMarkerJson(result.output, '### REBIND_RESULT_START ###', '### REBIND_RESULT_END ###');
        // Keep the IP binding for the pre-login probe: CODESYS cannot report it
        // back. A binding by scan replaces it, so the record is dropped then.
        if (/"rebound":\s*true/.test(json)) {
          rememberIpBinding(escaped, args.matchAddress && parseIpAddress(args.matchAddress) ? args.matchAddress : '');
        }
        return { content: [{ type: 'text' as const, text: `Rebind for ${args.projectFilePath}:\n${json}` }], isError: false };
      }
    )

  addTool(
      'grant_object_access',
      "Set Access Control permissions on a project object for a user group. Maps to the IDE's 'Properties -> Access Control' Groups/Actions/Permissions matrix (the dialog reachable via right-click -> Properties on any project object). Required for the Symbol Configuration object before a downloaded OPC UA server will expose any UserIdentityToken policies -- if the group has no View/Modify on the Symbol Configuration, the server has nothing to expose. Common usage: grant 'Everyone' View+Modify on 'CodesysRpi/Plc Logic/Application/Symbols' to enable OPC UA reads/writes for any authenticated user. Saves the project.",
      {
        projectFilePath: z.string().describe("Path to the project file."),
        objectPath: z.string().describe("Slash-separated path to the target object, e.g. 'CodesysRpi/Plc Logic/Application/Symbols' for the Symbol Configuration."),
        groupName: z.string().describe("Group whose permission to set (e.g. 'Everyone', 'Owner'). Use 'Everyone' for anonymous-OPC-UA scenarios."),
        permissions: z.array(z.enum(['View', 'Modify', 'Remove', 'AddRemoveChildren'])).optional().describe("Which permissions to apply. Omit or pass empty to apply all four."),
        state: z.enum(['Granted', 'Denied', 'Default']).optional().describe("Granted (default) explicitly allows. Denied explicitly blocks. Default clears the override and falls back to inheritance / default."),
      },
      async (args: {
        projectFilePath: string;
        objectPath: string;
        groupName: string;
        permissions?: Array<'View' | 'Modify' | 'Remove' | 'AddRemoveChildren'>;
        state?: 'Granted' | 'Denied' | 'Default';
      }) => {
        const escaped = resolvePath(args.projectFilePath, workspaceDir);
        const perms = (args.permissions && args.permissions.length > 0)
          ? args.permissions.join(',')
          : 'View,Modify,Remove,AddRemoveChildren';
        const script = scriptManager.prepareScriptWithHelpers(
          'grant_object_access',
          {
            PROJECT_FILE_PATH: escaped,
            OBJECT_PATH: args.objectPath,
            GROUP_NAME: args.groupName,
            PERMISSIONS: perms,
            STATE: args.state ?? 'Granted',
          },
          ['ensure_project_open', 'find_object_by_path']
        );
        const result = await executor.executeScript(script, 120_000);
        const success = result.success && result.output.includes('SCRIPT_SUCCESS');
        if (!success) {
          return formatToolResponse(result, '');
        }
        const json = extractMarkerJson(result.output, '### GRANT_ACCESS_RESULT_START ###', '### GRANT_ACCESS_RESULT_END ###');
        return { content: [{ type: 'text' as const, text: `Access for ${args.projectFilePath}:\n${json}` }], isError: false };
      }
    )

  addTool(
      'add_device_user',
      "Add (or update password of) a user in the PLC runtime's live User Management. Required for OPC UA authentication on CODESYS Control SP16+ -- the OPC UA server reads its UserIdentityToken policies from this database, NOT from CODESYSControl.cfg. Without at least one user, UaExpert/OPC UA clients get BadIdentityTokenInvalid. Requires an active device session; the script ensures one is open before calling create_live_user_management().",
      {
        projectFilePath: z.string().describe("Path to the project file."),
        applicationPath: z.string().optional().describe(APP_PATH_DESC),
        userName: z.string().describe("User name to add (or whose password to update if user already exists)."),
        userPassword: z.string().describe("Password for the user."),
        canChangePassword: z.boolean().optional().describe("If true (default), the user can change their own password."),
        mustChangePassword: z.boolean().optional().describe("If true, the user must change their password on next login. Default false."),
        deviceUser: z.string().optional().describe("Existing device user to log in with (a PLC that already has user management asks for one). Falls back to env CODESYS_DEVICE_USER. Never ask the user to fill in a login dialog."),
        devicePassword: z.string().optional().describe("Password of deviceUser. Falls back to env CODESYS_DEVICE_PASSWORD."),
      },
      async (args: { applicationPath?: string; projectFilePath: string; userName: string; userPassword: string; canChangePassword?: boolean; mustChangePassword?: boolean; deviceUser?: string; devicePassword?: string }) => {
        const escaped = resolvePath(args.projectFilePath, workspaceDir);
        const script = scriptManager.prepareScriptWithHelpers(
          'add_device_user',
          {
            PROJECT_FILE_PATH: escaped, APPLICATION_PATH: appPathLiteral(args.applicationPath),
            USER_NAME: args.userName,
            USER_PASSWORD: args.userPassword,
            CAN_CHANGE_PASSWORD: args.canChangePassword === false ? '0' : '1',
            MUST_CHANGE_PASSWORD: args.mustChangePassword === true ? '1' : '0',
            DEVICE_USER: pyStringLiteral(args.deviceUser || rememberedDeviceUser(escaped)),
            DEVICE_PASSWORD: pyStringLiteral(args.devicePassword || rememberedDevicePassword(escaped)),
          },
          ['register_device_credentials', 'ensure_project_open', 'select_application']
        );
        const result = await executor.executeScript(script, 30_000);
        const success = result.success && result.output.includes('SCRIPT_SUCCESS');
        if (!success) {
          return formatToolResponse(result, '');
        }
        const json = extractMarkerJson(result.output, '### DEVICE_USER_ADDED_START ###', '### DEVICE_USER_ADDED_END ###');
        return { content: [{ type: 'text' as const, text: `Device user for ${args.projectFilePath}:\n${json}` }], isError: false };
      }
    )

  addTool(
      'remove_library',
      "Removes a library reference from the CODESYS project's Library Manager. Idempotent: if the named library is not currently referenced, the tool succeeds with a no-op confirmation rather than an error. Accepts either the bare library name (e.g. 'Standard') or the fully-qualified 'Name, Version (Company)' form. Verifies removal in lm.references before saving. Per helpme-codesys.com ScriptLibManObject docs and the local SP22 stub Stubs/scriptengine/ScriptLibManObject.pyi.",
      {
        projectFilePath: z.string().describe("Path to the project file."),
        applicationPath: z.string().optional().describe(APP_PATH_DESC),
        libraryName: z.string().describe("Bare name of the library to remove (e.g. 'Standard', 'Util'). Must match a reference currently present in the project's Library Manager."),
        libraryFqnOrName: z.string().optional().describe("Optional fully-qualified name 'Name, Version (Company)' to target a specific version when multiple references with the same bare name exist. Falls back to libraryName when omitted."),
      },
      async (args: { applicationPath?: string; projectFilePath: string; libraryName: string; libraryFqnOrName?: string }) => {
        const escaped = resolvePath(args.projectFilePath, workspaceDir);
        const fqn = (args.libraryFqnOrName || args.libraryName).trim();
        const script = scriptManager.prepareScriptWithHelpers(
          'remove_library',
          {
            PROJECT_FILE_PATH: escaped, APPLICATION_PATH: appPathLiteral(args.applicationPath),
            LIBRARY_NAME: args.libraryName.trim(),
            LIBRARY_FQN_OR_NAME: fqn,
          },
          ['ensure_project_open', 'select_application']
        );
        const result = await executor.executeScript(script);
        // Script emits "Library Not Present:" on the idempotent no-op path
        // and "Library Removed:" on actual removal.
        const noopHit = result.output.includes('Library Not Present:');
        const successMessage = noopHit
          ? `Library '${args.libraryName}' not referenced in ${args.projectFilePath}. No-op.`
          : `Library '${args.libraryName}' removed from ${args.projectFilePath}. Project saved.`;
        return await formatModifyingResponse(result, successMessage, escaped, mirrorCtx);
      }
    )

  addTool(
      'find_symbol_config',
      "Locate the Symbol Configuration object(s) in a CODESYS project. Walks the project tree and reports every node where is_symbol_config==True (one per Application typically). Returns object name, slash-separated path, and id. If no Symbol Configuration exists, the tool returns count=0 and hints at create_symbol_config. Read-only.",
      {
        projectFilePath: z.string().describe("Path to the project file."),
        applicationPath: z.string().optional().describe(APP_PATH_DESC),
      },
      async (args: { applicationPath?: string; projectFilePath: string }) => {
        const escaped = resolvePath(args.projectFilePath, workspaceDir);
        const script = scriptManager.prepareScriptWithHelpers(
          'find_symbol_config',
          { PROJECT_FILE_PATH: escaped, APPLICATION_PATH: appPathLiteral(args.applicationPath) },
          SYMCONF_HELPERS
        );
        const result = await executor.executeScript(script);
        return formatToolResponse(result, result.output);
      }
    )

  addTool(
      'list_all_signatures',
      "List every signature (POU / FunctionBlock / Method / Function) the Symbol Configuration could potentially export. Wraps ScriptSymbolConfigObject.get_all_signatures(compile=bool). Default compile=false returns the cached list (may be empty if the application has not been built since opening). Pass compile=true to force application.build() first -- authoritative but slow on large projects.",
      {
        projectFilePath: z.string().describe("Path to the project file."),
        applicationPath: z.string().optional().describe(APP_PATH_DESC),
        compile: z.boolean().optional().describe("If true, build the application before generating the list (slow but authoritative). Default false uses the cached list."),
      },
      async (args: { applicationPath?: string; projectFilePath: string; compile?: boolean }) => {
        const escaped = resolvePath(args.projectFilePath, workspaceDir);
        const script = scriptManager.prepareScriptWithHelpers(
          'list_all_signatures',
          {
            PROJECT_FILE_PATH: escaped, APPLICATION_PATH: appPathLiteral(args.applicationPath),
            COMPILE_FLAG: args.compile ? '1' : '0',
          },
          SYMCONF_HELPERS
        );
        const result = await executor.executeScript(script);
        return formatToolResponse(result, result.output);
      }
    )

  addTool(
      'list_all_datatypes',
      "List every data type (struct / enum / alias / union) the Symbol Configuration could potentially export. Wraps ScriptSymbolConfigObject.get_all_datatypes(compile=bool). Same compile=true semantics as list_all_signatures.",
      {
        projectFilePath: z.string().describe("Path to the project file."),
        applicationPath: z.string().optional().describe(APP_PATH_DESC),
        compile: z.boolean().optional().describe("If true, build the application before generating the list. Default false uses the cached list."),
      },
      async (args: { applicationPath?: string; projectFilePath: string; compile?: boolean }) => {
        const escaped = resolvePath(args.projectFilePath, workspaceDir);
        const script = scriptManager.prepareScriptWithHelpers(
          'list_all_datatypes',
          {
            PROJECT_FILE_PATH: escaped, APPLICATION_PATH: appPathLiteral(args.applicationPath),
            COMPILE_FLAG: args.compile ? '1' : '0',
          },
          SYMCONF_HELPERS
        );
        const result = await executor.executeScript(script);
        return formatToolResponse(result, result.output);
      }
    )

  addTool(
      'list_configured_symbols',
      "List the signatures + datatypes that are CURRENTLY configured for export by the Symbol Configuration (i.e. the user has ticked them in the IDE grid, or set_symbol_access has set their configured_access). For each variable: configured_access (what's set), maximal_access (the upper bound), effective_access (post-clamp), and exported_via_attribute (true if the export was driven by a {attribute 'symbol' := ...} pragma). Read-only.",
      {
        projectFilePath: z.string().describe("Path to the project file."),
        applicationPath: z.string().optional().describe(APP_PATH_DESC),
      },
      async (args: { applicationPath?: string; projectFilePath: string }) => {
        const escaped = resolvePath(args.projectFilePath, workspaceDir);
        const script = scriptManager.prepareScriptWithHelpers(
          'list_configured_symbols',
          { PROJECT_FILE_PATH: escaped, APPLICATION_PATH: appPathLiteral(args.applicationPath) },
          SYMCONF_HELPERS
        );
        const result = await executor.executeScript(script);
        return formatToolResponse(result, result.output);
      }
    )

  addTool(
      'get_symbol_config_settings',
      "Read every knob on the Symbol Configuration object: content_feature_flags (OPC UA / IncludeComments / IncludeAttributes / IncludeExecutables / etc.), symbol_attribute_filter_type and _data, symbol_comment_filter_type, enable_direct_io_access (plus any obstacles that would block enabling it), and the client-side layout calculator. Both 'configured' and 'effective' values are reported where the API distinguishes them. Read-only.",
      {
        projectFilePath: z.string().describe("Path to the project file."),
        applicationPath: z.string().optional().describe(APP_PATH_DESC),
      },
      async (args: { applicationPath?: string; projectFilePath: string }) => {
        const escaped = resolvePath(args.projectFilePath, workspaceDir);
        const script = scriptManager.prepareScriptWithHelpers(
          'get_symbol_config_settings',
          { PROJECT_FILE_PATH: escaped, APPLICATION_PATH: appPathLiteral(args.applicationPath) },
          SYMCONF_HELPERS
        );
        const result = await executor.executeScript(script);
        return formatToolResponse(result, result.output);
      }
    )

  addTool(
      'create_symbol_config',
      "Add a Symbol Configuration object under an Application. Wraps ScriptApplicationSymbolConfigExtension.create_symbol_config(export_comments_to_xml, support_opc_ua, layout_guid). IDEMPOTENT: if a Symbol Configuration already exists anywhere in the project tree, the tool no-ops with success and returns the existing object's path -- it does NOT add a duplicate. Saves the project on actual creation. AUTO-COMPILE: on success the tool runs compile_project automatically (symbol artifacts only land in the .app/.crc after a build), and appends the build outcome to the response.",
      {
        projectFilePath: z.string().describe("Path to the project file."),
        applicationPath: z.string().optional().describe("Slash-separated path to the Application (e.g. 'CodesysRpi/Plc Logic/Application'), or just 'Application'. Empty/omitted = use the project's active application."),
        exportCommentsToXml: z.boolean().optional().describe("Pass to the API's export_comments_to_xml flag. Default true."),
        supportOpcUa: z.boolean().optional().describe("Pass to the API's support_opc_ua flag. Default true."),
        layoutCalculator: z.enum(['compatibility', 'optimized']).optional().describe("Which client-side layout calculator to register. 'compatibility' (default) uses Guid.Empty (always available). 'optimized' uses {0141eb75-141b-4ea1-9a8c-75f952b22a6c} (V3.5.7.0+, requires compiler version 3.5.7.0+)."),
      },
      async (args: {
        projectFilePath: string;
        applicationPath?: string;
        exportCommentsToXml?: boolean;
        supportOpcUa?: boolean;
        layoutCalculator?: 'compatibility' | 'optimized';
      }) => {
        const escaped = resolvePath(args.projectFilePath, workspaceDir);
        const script = scriptManager.prepareScriptWithHelpers(
          'create_symbol_config',
          {
            PROJECT_FILE_PATH: escaped,
            // A Python literal: the select_application helper reads it unquoted.
            APPLICATION_PATH: appPathLiteral(args.applicationPath),
            EXPORT_COMMENTS_TO_XML: args.exportCommentsToXml === false ? '0' : '1',
            SUPPORT_OPC_UA: args.supportOpcUa === false ? '0' : '1',
            LAYOUT_CALCULATOR: args.layoutCalculator ?? 'compatibility',
          },
          [...SYMCONF_HELPERS, 'find_object_by_path']
        );
        const result = await executor.executeScript(script);
        const initial = await formatModifyingResponse(
          result,
          `Symbol Configuration ensured under '${args.applicationPath ?? '<active application>'}' in ${args.projectFilePath}.`,
          escaped,
          mirrorCtx
        );
        return await withAutoCompile(initial, escaped, args.projectFilePath);
      }
    )

  addTool(
      'set_symbol_config_settings',
      "Partial-update of any subset of Symbol Configuration knobs. Only fields you supply are written; others are left alone. Saves the project after applying changes. Refuses to enable direct I/O access if check_effective_direct_io_access reports obstacles. AUTO-COMPILE: on success the tool runs compile_project automatically so the new settings land in the symbol artifacts.",
      {
        projectFilePath: z.string().describe("Path to the project file."),
        applicationPath: z.string().optional().describe(APP_PATH_DESC),
        contentFeatureFlags: z.array(z.string()).optional().describe("Bitmask members to combine into content_feature_flags. Allowed members: SupportOPCUA, IncludeComments, IncludeAttributes, IncludeTypeNodeAttributes, IncludeExecutables, UseEmptyNamespaceByDefault, XmlIncludeNodeFlags, XmlIncludeComments, XmlIncludeAttributes, XmlIncludeTypeNodeAttributes, XmlIncludeExecutables. Pass [] or omit to leave unchanged. Pass ['None'] to clear all flags."),
        attributeFilterType: z.enum(['None', 'All', 'SimpleIdentifiers', 'Prefix', 'Regex']).optional().describe("symbol_attribute_filter_type. None disables, All matches every attribute, SimpleIdentifiers matches single IEC identifiers, Prefix/Regex use attributeFilterData."),
        attributeFilterData: z.string().optional().describe("Filter pattern for attributeFilterType=Prefix or Regex. Ignored for None/All/SimpleIdentifiers."),
        commentFilterType: z.enum(['None', 'NormalComments', 'DocuComments', 'Both', 'PreferNormalComments', 'PreferDocuComments']).optional().describe("symbol_comment_filter_type. NormalComments = // and (* *) only. DocuComments = /// only. Both = combine. Prefer* picks one with the other as fallback."),
        enableDirectIoAccess: z.boolean().optional().describe("enable_direct_io_access. Refused if obstacles exist (compiler version too old, or symbol config is configured as a child object)."),
        layoutCalculator: z.enum(['compatibility', 'optimized']).optional().describe("Which client-side layout calculator GUID to set."),
      },
      async (args: { applicationPath?: string;
        projectFilePath: string;
        contentFeatureFlags?: string[];
        attributeFilterType?: 'None' | 'All' | 'SimpleIdentifiers' | 'Prefix' | 'Regex';
        attributeFilterData?: string;
        commentFilterType?: 'None' | 'NormalComments' | 'DocuComments' | 'Both' | 'PreferNormalComments' | 'PreferDocuComments';
        enableDirectIoAccess?: boolean;
        layoutCalculator?: 'compatibility' | 'optimized';
      }) => {
        const escaped = resolvePath(args.projectFilePath, workspaceDir);
  
        const cffInt = combineContentFeatureFlags(args.contentFeatureFlags);
        const applyContentFlags = cffInt !== null;
  
        const script = scriptManager.prepareScriptWithHelpers(
          'set_symbol_config_settings',
          {
            PROJECT_FILE_PATH: escaped, APPLICATION_PATH: appPathLiteral(args.applicationPath),
            APPLY_CONTENT_FLAGS: applyContentFlags ? '1' : '0',
            CONTENT_FLAGS_INT: applyContentFlags ? String(cffInt) : '0',
            APPLY_ATTR_FILTER_TYPE: args.attributeFilterType !== undefined ? '1' : '0',
            ATTR_FILTER_TYPE: args.attributeFilterType ?? 'None',
            APPLY_ATTR_FILTER_DATA: args.attributeFilterData !== undefined ? '1' : '0',
            ATTR_FILTER_DATA: args.attributeFilterData ?? '',
            APPLY_COMMENT_FILTER_TYPE: args.commentFilterType !== undefined ? '1' : '0',
            COMMENT_FILTER_TYPE: args.commentFilterType ?? 'None',
            APPLY_DIRECT_IO: args.enableDirectIoAccess !== undefined ? '1' : '0',
            DIRECT_IO: args.enableDirectIoAccess ? '1' : '0',
            APPLY_LAYOUT: args.layoutCalculator !== undefined ? '1' : '0',
            LAYOUT_CALCULATOR: args.layoutCalculator ?? 'compatibility',
          },
          SYMCONF_HELPERS
        );
        const result = await executor.executeScript(script);
        const initial = await formatModifyingResponse(
          result,
          `Symbol Configuration settings updated for ${args.projectFilePath}.`,
          escaped,
          mirrorCtx
        );
        return await withAutoCompile(initial, escaped, args.projectFilePath);
      }
    )

  addTool(
      'set_symbol_access',
      "Set the configured_access for a single variable inside one signature. Locates the signature by full-qualified name (FQN), e.g. 'PLC_PRG' or 'Application.PLC_PRG' (the application's own POUs are listed without the prefix; both forms work). If the signature isn't yet in the configured set the tool tries the all-signatures view too, so you can use this to TICK a not-yet-exported variable. Saves the project. AUTO-COMPILE: on success the tool runs compile_project automatically so the new access lands in the symbol artifacts.",
      {
        projectFilePath: z.string().describe("Path to the project file."),
        applicationPath: z.string().optional().describe(APP_PATH_DESC),
        signatureFqn: z.string().describe("Full-qualified name of the signature, e.g. 'Application.PLC_PRG' or 'Standard.TON'."),
        variableName: z.string().describe("The variable's name as it appears in sig.variables, e.g. 'nCounter'."),
        access: z.enum(['None', 'ReadOnly', 'WriteOnly', 'ReadWrite']).describe("Desired access. None=hide. ReadOnly=expose for read. WriteOnly=expose for write. ReadWrite=both."),
        libraryId: z.string().optional().describe("Optional library_id to disambiguate when the FQN exists in multiple namespaces."),
      },
      async (args: { applicationPath?: string;
        projectFilePath: string;
        signatureFqn: string;
        variableName: string;
        access: 'None' | 'ReadOnly' | 'WriteOnly' | 'ReadWrite';
        libraryId?: string;
      }) => {
        const escaped = resolvePath(args.projectFilePath, workspaceDir);
        const script = scriptManager.prepareScriptWithHelpers(
          'set_symbol_access',
          {
            PROJECT_FILE_PATH: escaped, APPLICATION_PATH: appPathLiteral(args.applicationPath),
            SIGNATURE_FQN: args.signatureFqn,
            VARIABLE_NAME: args.variableName,
            ACCESS: args.access,
            LIBRARY_ID: args.libraryId ?? '',
            ENSURE_CONFIGURED: '1',
          },
          SYMCONF_HELPERS
        );
        const result = await executor.executeScript(script);
        const initial = await formatModifyingResponse(
          result,
          `Symbol access set: ${args.signatureFqn}.${args.variableName} = ${args.access}.`,
          escaped,
          mirrorCtx
        );
        return await withAutoCompile(initial, escaped, args.projectFilePath);
      }
    )

  addTool(
      'set_signature_access_bulk',
      "Set configured_access for EVERY variable inside a signature to the same value. Variables whose maximal_access doesn't permit the requested level are skipped (reported in the response). Useful for 'expose all of PLC_PRG as ReadWrite' in one shot. AUTO-COMPILE: on success the tool runs compile_project automatically so the new access lands in the symbol artifacts.",
      {
        projectFilePath: z.string().describe("Path to the project file."),
        applicationPath: z.string().optional().describe(APP_PATH_DESC),
        signatureFqn: z.string().describe("Full-qualified name of the signature, e.g. 'Application.PLC_PRG'."),
        access: z.enum(['None', 'ReadOnly', 'WriteOnly', 'ReadWrite']).describe("Access level to apply to every variable."),
        libraryId: z.string().optional().describe("Optional library_id to disambiguate."),
      },
      async (args: { applicationPath?: string;
        projectFilePath: string;
        signatureFqn: string;
        access: 'None' | 'ReadOnly' | 'WriteOnly' | 'ReadWrite';
        libraryId?: string;
      }) => {
        const escaped = resolvePath(args.projectFilePath, workspaceDir);
        const script = scriptManager.prepareScriptWithHelpers(
          'set_signature_access_bulk',
          {
            PROJECT_FILE_PATH: escaped, APPLICATION_PATH: appPathLiteral(args.applicationPath),
            SIGNATURE_FQN: args.signatureFqn,
            ACCESS: args.access,
            LIBRARY_ID: args.libraryId ?? '',
          },
          SYMCONF_HELPERS
        );
        const result = await executor.executeScript(script);
        const initial = await formatModifyingResponse(
          result,
          `Signature ${args.signatureFqn} bulk access set to ${args.access}.`,
          escaped,
          mirrorCtx
        );
        return await withAutoCompile(initial, escaped, args.projectFilePath);
      }
    )

  addTool(
      'export_symbol_xsd',
      "Write the Symbol Configuration XSD schema (the bytes returned by get_symbol_configuration_xsd()) to a file. The schema describes the XML the runtime emits at download. Use it to validate downstream symbol XML in CI. Refuses if the parent directory of outputFilePath doesn't exist.",
      {
        projectFilePath: z.string().describe("Path to the project file."),
        applicationPath: z.string().optional().describe(APP_PATH_DESC),
        outputFilePath: z.string().describe("Where to write the XSD bytes (UTF-8). Parent directory must exist."),
      },
      async (args: { applicationPath?: string; projectFilePath: string; outputFilePath: string }) => {
        const escaped = resolvePath(args.projectFilePath, workspaceDir);
        const outEscaped = resolvePath(args.outputFilePath, workspaceDir);
        const script = scriptManager.prepareScriptWithHelpers(
          'export_symbol_xsd',
          {
            PROJECT_FILE_PATH: escaped, APPLICATION_PATH: appPathLiteral(args.applicationPath),
            OUTPUT_FILE_PATH: outEscaped,
          },
          SYMCONF_HELPERS
        );
        const result = await executor.executeScript(script);
        return formatToolResponse(
          result,
          `Symbol Configuration XSD written to ${args.outputFilePath}.`
        );
      }
    )

  addTool(
      'read_running_version_online',
      "Reads the running project's version from a connected PLC over the CODESYS online protocol (port 11740 / gateway). Returns the value of `_MCP_PROJECT_VERSION.sVersion` -- the runtime anchor that bump_project_version maintains automatically. Use this to confirm what version the live PLC is actually running, independently of whatever's in the .project file or the mcp-mirror/. Provides actionable error messages when the GVL is missing (project never bumped) or the boot application is stale (downloaded before the last bump). Implementation: ensure_project_open + ensure_online_connection + read_value('_MCP_PROJECT_VERSION.sVersion').",
      {
        projectFilePath: z.string().describe("Path to the project file. The tool opens it if not already primary, connects to its configured device, and reads the version anchor."),
        applicationPath: z.string().optional().describe(APP_PATH_DESC),
      },
      async (args: { applicationPath?: string; projectFilePath: string }) => {
        const escaped = resolvePath(args.projectFilePath, workspaceDir);
        const script = scriptManager.prepareScriptWithHelpers(
          'read_running_version_online',
          { PROJECT_FILE_PATH: escaped, APPLICATION_PATH: appPathLiteral(args.applicationPath) },
          ['ensure_project_open', 'select_application', 'ensure_online_connection']
        );
        const result = await executor.executeScript(script);
        // Pull the version out of the script's RUNNING_VERSION line
        const match = /RUNNING_VERSION: (\S+)/.exec(result.output || '');
        const version = match ? match[1] : '?';
        return formatToolResponse(
          result,
          `Running version on PLC: ${version}\n(read from _MCP_PROJECT_VERSION.sVersion via CODESYS online protocol)`
        );
      }
    )
}