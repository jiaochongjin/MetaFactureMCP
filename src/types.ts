/**
 * metafacture-mcp 共享类型定义。
 */

export type RequestId = string;
export type SessionId = string;

/** Node.js 写入 commands/ 目录的命令文件。 */
export interface IpcCommand {
  requestId: RequestId;
  scriptPath: string;
  timestamp: number;
}

/** watcher 写入 results/ 目录的执行结果。 */
export interface IpcResult {
  requestId: RequestId;
  success: boolean;
  output: string;
  error: string;
  timestamp: number;
}

/** MetaFacture 进程生命周期状态。 */
export type MetaFactureState = 'stopped' | 'launching' | 'ready' | 'stopping' | 'error';

/** 启动 MetaFacture 所需配置。 */
export interface LauncherConfig {
  /** MetaFacture.exe 的绝对路径。 */
  exePath: string;
  /** 传给 --profile= 的配置文件名（不含 .profile.xml），例如 "CODESYS V3.5 SP18 Patch 88"。 */
  profileName: string;
  /** 工作目录，用于解析相对工程路径。 */
  workspaceDir: string;
  /** 单条命令默认超时（毫秒）。 */
  timeoutMs?: number;
}

/** 启动器运行状态。 */
export interface LauncherStatus {
  state: MetaFactureState;
  pid: number | null;
  sessionId: SessionId | null;
  ipcDir: string | null;
  startedAt: number | null;
  lastError: string | null;
  /** true 表示当前会话是从旧会话接管而来（不是本进程启动的）。 */
  adopted: boolean;
  /** true 表示当前会话来自 attach 脚本（用户手动打开的 MetaFacture）。 */
  attached: boolean;
}

/** 文件 IPC 配置。 */
export interface IpcConfig {
  baseDir: string;
  commandTimeoutMs: number;
  pollIntervalMs: number;
  maxPollIntervalMs: number;
  deleteResultAfterRead: boolean;
}

/** 服务端完整配置。 */
export interface ServerConfig extends LauncherConfig {
  /** metafacture-mcp 版本号。 */
  serverVersion: string;
  /** MetaFacture 安装目录。 */
  installDir: string;
  /** MetaFacture 产品版本，例如 1.2.3.1-beta。 */
  metafactureVersion: string;
  /** 底层 CODESYS 版本，例如 3.5.18.88。 */
  codesysVersion: string;
  autoLaunch: boolean;
  keepAlive: boolean;
  timeoutMs: number;
  fallbackHeadless: boolean;
  verbose: boolean;
  debug: boolean;
  mode: ExecutionMode;
}

/** Python 脚本模板参数。 */
export type ScriptParams = Record<string, string>;

/** 执行模式：persistent（可见 UI 的常驻实例）或 headless（每条命令 --noUI 启动）。 */
export type ExecutionMode = 'persistent' | 'headless';

/** 脚本执行器接口（persistent / headless 共用）。 */
export interface ScriptExecutor {
  executeScript(content: string, timeoutMs?: number): Promise<IpcResult>;
}