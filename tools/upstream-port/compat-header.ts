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

/*__MODULE_HELPERS__*/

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

  /*__FUNC_HELPERS__*/

  /*__BLOCKS__*/
}