/**
 * MetaFacture 启动器与会话管理。
 *
 * persistent 模式：启动一次可见 UI 的 MetaFacture.exe（附带 watcher.py），
 * 之后每条 MCP 工具调用通过文件 IPC 交给该实例执行。
 * 同时负责：
 *  - 接管（adopt）上一次会话遗留的、仍然存活的 watcher 会话；
 *  - 优雅关闭（含未保存工程检查）；
 *  - 管理员权限预检（MetaFacture.exe 清单为 requireAdministrator）；
 *  - 进程健康监控。
 */

import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { spawn, execFileSync, ChildProcess } from 'child_process';
import { v4 as uuidv4 } from 'uuid';
import { LauncherConfig, LauncherStatus, MetaFactureState, IpcResult, ScriptExecutor } from './types';
import { IpcClient, DEFAULT_IPC_CONFIG } from './ipc';
import { ScriptManager } from './script-manager';
import { launcherLog } from './logger';

/** %TEMP% 下的会话根目录名。 */
export const SESSION_DIR_PREFIX = 'metafacture-mcp';
/** attach 会话目录前缀。 */
export const ATTACH_SESSION_PREFIX = 'attach-';

const READY_TIMEOUT_MS = 180_000;
const READY_POLL_MS = 500;
const SHUTDOWN_WAIT_MS = 6_000;
const HEALTH_CHECK_INTERVAL_MS = 5_000;
const OWNER_FILE = 'owner.json';
const ADOPT_PING_TIMEOUT_MS = 8_000;
const FAILED_SESSION_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const TERMINATED_SESSION_MAX_AGE_MS = 60 * 1000;

/** 本机正在运行的 MetaFacture 进程。 */
export interface RunningMetaFacture {
  pid: number;
  /** 可执行文件路径；权限不足读不到时为 null */
  exePath: string | null;
}

export type UnsavedChoice = 'ask' | 'save' | 'discard' | 'keep-open';

/** 需要用户/上层做决定时抛出的错误（工具调用会把它原样返回给 AI/用户）。 */
export class DecisionNeededError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DecisionNeededError';
  }
}

/** MetaFacture 需要管理员权限而当前进程未提升时抛出。 */
export class ElevationRequiredError extends Error {
  readonly code = 'ELEVATION_REQUIRED';
  constructor(message: string) {
    super(message);
    this.name = 'ElevationRequiredError';
  }
}

/** 可注入依赖（单元测试用）。 */
export interface LauncherDeps {
  findRunning?: () => RunningMetaFacture[];
  isElevated?: () => boolean;
  sessionBaseDir?: string;
  readyTimeoutMs?: number;
  readyPollMs?: number;
  healthIntervalMs?: number;
  adoptPingTimeoutMs?: number;
  /** 关闭时等待进程退出的毫秒数（测试用）。 */
  shutdownWaitMs?: number;
  /** 注入用：替换 child_process.spawn。 */
  spawnProcess?: (
    exePath: string,
    args: string[],
    options: { detached: boolean; shell: boolean; windowsHide: boolean; stdio: 'ignore'; cwd: string }
  ) => ChildProcess;
  /** 注入用：非提权 MCP 通过 UAC 自行拉起 MetaFacture（测试可替换）。 */
  spawnElevatedProcess?: (exePath: string, args: string[], cwd: string) => void;
  /** 注入用：任务栏关闭失败时通过 UAC 强制结束提升进程（测试可替换）。 */
  elevatedKillProcess?: (pid: number) => void;
}

interface ReadySignal {
  version?: string;
  pid?: number;
  ipc_dir?: string;
  timestamp?: number;
}

interface SessionCandidate {
  dir: string;
  pid: number;
  attached: boolean;
  mtimeMs: number;
}

/** 判断路径是否相等（Windows 风格：忽略大小写、斜杠方向、末尾分隔符）。 */
export function pathsEqual(a: string, b: string): boolean {
  const norm = (s: string) =>
    s.trim().replace(/^"+|"+$/g, '').replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase();
  return norm(a) === norm(b);
}

/** 判断 pid 是否存活；EPERM 表示进程存在但无权发信号（例如对方已提升），按存活处理。 */
export function pidAlive(pid: number): boolean {
  if (!pid || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    return code === 'EPERM';
  }
}

/** 查询本机正在运行的 MetaFacture.exe 进程。 */
export function findRunningMetaFacture(): RunningMetaFacture[] {
  if (process.platform !== 'win32') return [];
  const ps = [
    "$ErrorActionPreference = 'SilentlyContinue'",
    "$p = Get-CimInstance Win32_Process -Filter \"Name='MetaFacture.exe'\" | Select-Object ProcessId,ExecutablePath",
    'if ($p) { $p | ConvertTo-Json -Compress }',
  ].join('\n');
  try {
    const out = execFileSync(
      'powershell.exe',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', ps],
      { encoding: 'utf-8', timeout: 15_000, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }
    );
    const trimmed = out.replace(/^\uFEFF/, '').trim();
    if (!trimmed) return [];
    const parsed = JSON.parse(trimmed);
    const arr = Array.isArray(parsed) ? parsed : [parsed];
    const result: RunningMetaFacture[] = [];
    for (const item of arr) {
      const e = item as { ProcessId?: unknown; ExecutablePath?: unknown };
      if (typeof e.ProcessId !== 'number') continue;
      result.push({
        pid: e.ProcessId,
        exePath: typeof e.ExecutablePath === 'string' ? e.ExecutablePath : null,
      });
    }
    return result;
  } catch {
    return [];
  }
}

let elevatedCache: boolean | undefined;

/** 当前进程是否已提升（Windows 管理员）。非 Windows 返回 true。 */
export function isProcessElevated(): boolean {
  if (process.platform !== 'win32') return true;
  if (elevatedCache !== undefined) return elevatedCache;
  try {
    const out = execFileSync('whoami.exe', ['/groups'], {
      encoding: 'utf-8',
      timeout: 10_000,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    // S-1-16-12288 = 高完整性（管理员提升），S-1-16-16384 = System
    elevatedCache = /S-1-16-(12288|16384)/.test(out);
  } catch {
    elevatedCache = false;
  }
  return elevatedCache;
}

/** 清理测试缓存用（仅测试）。 */
export function resetElevationCache(): void {
  elevatedCache = undefined;
}

function readJsonFile<T>(file: string): T | null {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf-8')) as T;
  } catch {
    return null;
  }
}

function writeOwner(ipcDir: string): void {
  try {
    fs.writeFileSync(path.join(ipcDir, OWNER_FILE), JSON.stringify({ serverPid: process.pid, startedAt: Date.now() }));
  } catch {
    // 写不了 owner.json 不影响主流程
  }
}

export class MetaFactureLauncher implements ScriptExecutor {
  private config: LauncherConfig;
  private deps: Required<Pick<LauncherDeps, 'findRunning' | 'isElevated' | 'sessionBaseDir'>> &
    Pick<
      LauncherDeps,
      | 'readyTimeoutMs'
      | 'readyPollMs'
      | 'healthIntervalMs'
      | 'adoptPingTimeoutMs'
      | 'shutdownWaitMs'
      | 'spawnProcess'
      | 'spawnElevatedProcess'
      | 'elevatedKillProcess'
    >;

  private state: MetaFactureState = 'stopped';
  private pid: number | null = null;
  private sessionId: string | null = null;
  private ipcDir: string | null = null;
  private ipcClient: IpcClient | null = null;
  private startedAt: number | null = null;
  private lastError: string | null = null;
  private adopted = false;
  private attached = false;
  private launchInFlight: Promise<void> | null = null;
  private launchProjectPath: string | null = null;
  private healthTimer: NodeJS.Timeout | null = null;
  private stateListeners = new Set<(state: MetaFactureState) => void>();

  constructor(config: LauncherConfig, deps: LauncherDeps = {}) {
    this.config = config;
    this.deps = {
      findRunning: deps.findRunning ?? findRunningMetaFacture,
      isElevated: deps.isElevated ?? isProcessElevated,
      sessionBaseDir: deps.sessionBaseDir ?? path.join(os.tmpdir(), SESSION_DIR_PREFIX),
      readyTimeoutMs: deps.readyTimeoutMs,
      readyPollMs: deps.readyPollMs,
      healthIntervalMs: deps.healthIntervalMs,
      adoptPingTimeoutMs: deps.adoptPingTimeoutMs,
      shutdownWaitMs: deps.shutdownWaitMs,
      spawnProcess: deps.spawnProcess,
      spawnElevatedProcess: deps.spawnElevatedProcess,
      elevatedKillProcess: deps.elevatedKillProcess,
    };
  }

  get sessionBaseDir(): string {
    return this.deps.sessionBaseDir;
  }

  onStateChange(callback: (state: MetaFactureState) => void): void {
    this.stateListeners.add(callback);
  }

  private setState(state: MetaFactureState): void {
    this.state = state;
    for (const cb of this.stateListeners) {
      try {
        cb(state);
      } catch {
        // 监听者异常不影响状态机
      }
    }
  }

  isPidAlive(pid: number): boolean {
    return pidAlive(pid);
  }

  getStatus(): LauncherStatus {
    return {
      state: this.state,
      pid: this.pid,
      sessionId: this.sessionId,
      ipcDir: this.ipcDir,
      startedAt: this.startedAt,
      lastError: this.lastError,
      adopted: this.adopted,
      attached: this.attached,
    };
  }

  isRunning(): boolean {
    return this.state === 'ready' && this.pid !== null && this.isPidAlive(this.pid);
  }

  private createIpcClient(dir: string, timeoutMs?: number): IpcClient {
    return new IpcClient({
      baseDir: dir,
      ...DEFAULT_IPC_CONFIG,
      commandTimeoutMs: timeoutMs ?? this.config.timeoutMs ?? DEFAULT_IPC_CONFIG.commandTimeoutMs,
    });
  }

  /** 列出 %TEMP%\metafacture-mcp 下的所有会话目录及状态（不做修改）。 */
  listSessions(): Array<{
    dir: string;
    pid: number | null;
    alive: boolean;
    attached: boolean;
    ownerPid: number | null;
    ownerAlive: boolean;
    terminated: boolean;
  }> {
    const base = this.sessionBaseDir;
    let entries: string[];
    try {
      entries = fs.readdirSync(base);
    } catch {
      return [];
    }
    const list: Array<{
      dir: string;
      pid: number | null;
      alive: boolean;
      attached: boolean;
      ownerPid: number | null;
      ownerAlive: boolean;
      terminated: boolean;
    }> = [];
    for (const name of entries) {
      const dir = path.join(base, name);
      try {
        if (!fs.statSync(dir).isDirectory()) continue;
      } catch {
        continue;
      }
      const ready = readJsonFile<ReadySignal>(path.join(dir, 'ready.signal'));
      const owner = readJsonFile<{ serverPid?: number }>(path.join(dir, OWNER_FILE));
      const pid = typeof ready?.pid === 'number' ? ready.pid : null;
      const ownerPid = typeof owner?.serverPid === 'number' ? owner.serverPid : null;
      list.push({
        dir,
        pid,
        alive: pid !== null ? pidAlive(pid) : false,
        attached: name.startsWith(ATTACH_SESSION_PREFIX),
        ownerPid,
        ownerAlive: ownerPid !== null && ownerPid !== process.pid && pidAlive(ownerPid),
        terminated: fs.existsSync(path.join(dir, 'terminate.signal')),
      });
    }
    return list;
  }

  /** 清理无主的旧会话目录（不碰属于其他存活 MCP 服务或存活进程的会话）。 */
  pruneSessions(): void {
    const base = this.sessionBaseDir;
    const now = Date.now();
    for (const s of this.listSessions()) {
      try {
        if (s.dir === this.ipcDir) continue;
        if (s.ownerAlive) continue;
        if (s.alive && !s.terminated) continue;
        const stat = fs.statSync(s.dir);
        if (s.terminated) {
          if (now - stat.mtimeMs < TERMINATED_SESSION_MAX_AGE_MS) continue;
        } else if (s.pid === null || s.alive) {
          // 从未就绪且过旧（启动失败残留）
          if (now - stat.mtimeMs < FAILED_SESSION_MAX_AGE_MS) continue;
        } else if (s.pid !== null && !s.alive) {
          // 进程已退出的会话：可清理
        }
        fs.rmSync(s.dir, { recursive: true, force: true });
        launcherLog.debug(`已清理会话目录 ${s.dir}`);
      } catch {
        // 清理失败忽略
      }
    }
  }

  /** 尝试接管一个已有会话目录（进程存活、watcher 可应答）。 */
  async adoptSessionDir(dir: string, opts: { silent?: boolean } = {}): Promise<boolean> {
    const ready = readJsonFile<ReadySignal>(path.join(dir, 'ready.signal'));
    if (!ready || typeof ready.pid !== 'number' || !pidAlive(ready.pid)) return false;
    if (fs.existsSync(path.join(dir, 'terminate.signal'))) return false;

    const client = this.createIpcClient(dir, this.deps.adoptPingTimeoutMs ?? ADOPT_PING_TIMEOUT_MS);
    try {
      const res = await client.sendCommand('print("MCP_PONG")', this.deps.adoptPingTimeoutMs ?? ADOPT_PING_TIMEOUT_MS, {
        abortWhen: () => !pidAlive(ready.pid as number),
      });
      if (!res.success || !res.output.includes('MCP_PONG')) return false;
    } catch (err) {
      if (!opts.silent) launcherLog.debug(`接管探测失败 ${dir}: ${(err as Error).message}`);
      return false;
    }

    this.stopHealthMonitor();
    this.ipcClient = client;
    this.ipcDir = dir;
    this.sessionId = path.basename(dir);
    this.pid = ready.pid;
    this.attached = path.basename(dir).startsWith(ATTACH_SESSION_PREFIX);
    this.adopted = true;
    this.startedAt = Date.now();
    this.lastError = null;
    writeOwner(dir);
    this.setState('ready');
    this.startHealthMonitor();
    launcherLog.info(`已接管会话 ${this.sessionId}（PID ${this.pid}${this.attached ? '，attach 会话' : ''}）`);
    return true;
  }

  /** 扫描所有可接管会话（排除属于其他存活 MCP 服务的），按修改时间从新到旧尝试接管。 */
  async tryAdoptExistingSessions(): Promise<boolean> {
    const candidates: SessionCandidate[] = [];
    for (const s of this.listSessions()) {
      if (!s.alive || s.terminated || s.ownerAlive || s.pid === null) continue;
      try {
        candidates.push({
          dir: s.dir,
          pid: s.pid,
          attached: s.attached,
          mtimeMs: fs.statSync(s.dir).mtimeMs,
        });
      } catch {
        // 目录刚被删
      }
    }
    candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);
    for (const c of candidates) {
      if (await this.adoptSessionDir(c.dir, { silent: true })) return true;
    }
    return false;
  }

  async executeScript(content: string, timeoutMs?: number): Promise<IpcResult> {
    if (this.state !== 'ready' || !this.ipcClient) {
      throw new Error(`MetaFacture 尚未就绪（当前状态: ${this.state}）。请先调用 launch_metafacture 或 attach_metafacture。`);
    }
    if (this.pid !== null && !this.isPidAlive(this.pid)) {
      this.lastError = 'MetaFacture 进程已退出';
      this.pid = null;
      this.setState('error');
      throw new Error('MetaFacture 进程已退出，请重新调用 launch_metafacture。');
    }
    return this.ipcClient.sendCommand(content, timeoutMs, {
      abortWhen: () => this.pid !== null && !this.isPidAlive(this.pid),
    });
  }

  private psQuote(value: string): string {
    return `'${value.replace(/'/g, "''")}'`;
  }

  /** 通过 UAC 自行拉起 MetaFacture（当前 MCP 未提权时使用）。 */
  private launchElevatedViaUac(exePath: string, args: string[], cwd: string): void {
    const baseDir = this.ipcDir || path.join(this.sessionBaseDir, 'uac-launch');
    fs.mkdirSync(baseDir, { recursive: true });
    const ps1Path = path.join(baseDir, 'launch-elevated.ps1');
    // CODESYS 自己解析原始命令行，格式需保持为 --profile="..." --runscript="..."
    // 不能把整个 --profile=... 参数再包一层引号，否则 profile 名会带上引号被忽略。
    const argString = args
      .map((a) => {
        const eq = a.indexOf('=');
        if (eq > 0) return `${a.slice(0, eq)}="${a.slice(eq + 1).replace(/"/g, '\\"')}"`;
        return `"${a.replace(/"/g, '\\"')}"`;
      })
      .join(' ');
    const script = [
      "$ErrorActionPreference = 'Stop'",
      `Start-Process -FilePath ${this.psQuote(exePath)} -WorkingDirectory ${this.psQuote(cwd)} -Verb RunAs -ArgumentList ${this.psQuote(argString)} | Out-Null`,
    ].join('\r\n');
    fs.writeFileSync(ps1Path, '\uFEFF' + script, 'utf-8');
    try {
      execFileSync(
        'powershell.exe',
        ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', ps1Path],
        { encoding: 'utf-8', timeout: 120_000, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }
      );
    } catch (err) {
      const e = err as Error & { stderr?: Buffer | string };
      const detail = e.stderr ? String(e.stderr).trim() : e.message;
      throw new Error(detail || 'UAC 提权被取消或超时');
    }
  }

  /**
   * 通过 WMI 结束进程。普通权限 MCP 无法 taskkill 管理员进程，但 Win32_Process.Terminate
   * 由 WMI 服务端执行，可在不弹 UAC 的情况下结束同一用户已提权的 MetaFacture（包括 watcher 卡死场景）。
   */
  private killViaWmi(pid: number): boolean {
    if (process.platform !== 'win32') return false;
    const ps = [
      "$ErrorActionPreference = 'Stop'",
      `$p = Get-CimInstance Win32_Process -Filter 'ProcessId=${pid}' -ErrorAction SilentlyContinue`,
      'if ($p) { $p | Invoke-CimMethod -MethodName Terminate -ErrorAction SilentlyContinue | Out-Null }',
    ].join('; ');
    try {
      execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', ps], {
        encoding: 'utf-8',
        timeout: 15_000,
        windowsHide: true,
        stdio: ['ignore', 'ignore', 'ignore'],
      });
      return !pidAlive(pid);
    } catch {
      return !pidAlive(pid);
    }
  }

  /** watcher 无法处理 close.signal 时，通过 UAC 结束已提权的 MetaFacture。 */
  private killElevatedViaUac(pid: number | number[]): void {
    const pids = Array.isArray(pid) ? pid : [pid];
    if (this.deps.elevatedKillProcess) {
      for (const p of pids) this.deps.elevatedKillProcess(p);
      return;
    }
    const dir = path.join(this.sessionBaseDir, 'uac-kill');
    fs.mkdirSync(dir, { recursive: true });
    const targetPs1 = path.join(dir, `kill-target-${pids.join('-')}.ps1`);
    fs.writeFileSync(
      targetPs1,
      '\uFEFF' + `Stop-Process -Id ${pids.join(',')} -Force -ErrorAction SilentlyContinue`,
      'utf-8'
    );
    const launcherPs1 = path.join(dir, `kill-launcher-${pids.join('-')}.ps1`);
    const script = [
      "$ErrorActionPreference = 'Stop'",
      `Start-Process -FilePath 'powershell.exe' -Verb RunAs -WindowStyle Hidden -Wait -ArgumentList ${this.psQuote(
        `-NoProfile -ExecutionPolicy Bypass -File "${targetPs1}"`
      )} | Out-Null`,
    ].join('\r\n');
    fs.writeFileSync(launcherPs1, '\uFEFF' + script, 'utf-8');
    execFileSync(
      'powershell.exe',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', launcherPs1],
      { encoding: 'utf-8', timeout: 90_000, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }
    );
  }

  /** 启动一个新的 MetaFacture 实例（或接管已有会话）。projectPath 通过 --project 交给 IDE 原生加载 .mtproj。 */
  async launch(projectPath?: string): Promise<void> {
    if (projectPath) this.launchProjectPath = projectPath;
    if (this.launchInFlight) return this.launchInFlight;
    this.launchInFlight = this.doLaunch().finally(() => {
      this.launchInFlight = null;
    });
    return this.launchInFlight;
  }

  private async doLaunch(): Promise<void> {
    if (this.state === 'ready' && this.pid !== null && this.isPidAlive(this.pid)) {
      launcherLog.info('launch: 已经就绪，直接返回');
      return;
    }
    this.lastError = null;
    this.adopted = false;
    this.attached = false;

    if (!fs.existsSync(this.config.exePath)) {
      const err = `MetaFacture 可执行文件不存在: ${this.config.exePath}`;
      this.lastError = err;
      this.setState('error');
      throw new Error(err);
    }
    if (!this.config.profileName) {
      const err = '未指定 MetaFacture profile（--metafacture-profile 或自动探测失败）。';
      this.lastError = err;
      this.setState('error');
      throw new Error(err);
    }

    this.pruneSessions();

    // 1) 已有会话（上一次 MCP 会话遗留或用户 attach 的）→ 直接接管
    if (await this.tryAdoptExistingSessions()) {
      return;
    }

    // 管理员权限：MetaFacture.exe 清单是 requireAdministrator。
    // 当前 MCP 服务不是管理员时，不再要求用户手动启动/点 attach，而是自己通过
    // Windows UAC 提权启动 MetaFacture（用户只需在系统 UAC 弹窗点一次“是”）。
    // 首次提权会在 ready.signal 中出现新进程 PID，后续所有操作仍走同一个文件 IPC。

    const otherRunning = this.deps.findRunning();
    if (otherRunning.length > 0) {
      launcherLog.info(
        `检测到 ${otherRunning.length} 个无法接管的运行中 MetaFacture 实例（PID: ${otherRunning
          .map((p) => p.pid)
          .join(', ')}），将启动一个新实例；若其打开了同一个工程，打开负责该工程的实例或先关闭它。`
      );
    }

    this.setState('launching');
    this.sessionId = uuidv4();
    this.ipcDir = path.join(this.sessionBaseDir, this.sessionId);
    this.ipcClient = this.createIpcClient(this.ipcDir);
    await this.ipcClient.ensureDirectories();
    writeOwner(this.ipcDir);

    // 生成带实际 IPC 路径的 watcher.py
    const scriptManager = new ScriptManager();
    const watcherTemplate = scriptManager.loadTemplate('watcher');
    const watcherContent = scriptManager.interpolate(watcherTemplate, {
      IPC_BASE_DIR: this.ipcDir.replace(/\\/g, '\\\\'),
    });
    const watcherPath = path.join(this.ipcDir, 'watcher.py');
    fs.writeFileSync(watcherPath, watcherContent, 'utf-8');

    const exeDir = path.dirname(this.config.exePath);
    const args = [`--profile=${this.config.profileName}`, `--runscript=${watcherPath}`];
    const projectPath = this.launchProjectPath;
    this.launchProjectPath = null;
    if (projectPath) args.push(`--project=${projectPath}`);
    launcherLog.info(`启动: "${this.config.exePath}" ${args.map((a) => `"${a}"`).join(' ')}`);

    const elevate = process.platform === 'win32' && !this.deps.isElevated();
    let child: ChildProcess | null = null;
    // 用对象持有闭包内的状态，避免 TS 把 let 变量收窄成 null
    const procState: { spawnError: NodeJS.ErrnoException | null; exitedEarly: number | null } = {
      spawnError: null,
      exitedEarly: null,
    };
    if (elevate) {
      try {
        if (this.deps.spawnElevatedProcess) {
          this.deps.spawnElevatedProcess(this.config.exePath, args, exeDir);
        } else {
          this.launchElevatedViaUac(this.config.exePath, args, exeDir);
        }
      } catch (err) {
        const msg =
          `无法启动 MetaFacture（未获得管理员权限）：${(err as Error).message}\n` +
          '请在系统弹出的 UAC 提权窗口中点击“是”后重新调用 launch_metafacture；' +
          '若希望完全不弹 UAC，请以管理员身份运行 MCP 客户端一次。';
        this.lastError = msg;
        this.setState('error');
        throw new ElevationRequiredError(msg);
      }
    } else {
      try {
        const spawnOptions = {
          detached: true,
          shell: false,
          windowsHide: false,
          stdio: 'ignore' as const,
          cwd: exeDir,
        };
        child = this.deps.spawnProcess
          ? this.deps.spawnProcess(this.config.exePath, args, spawnOptions)
          : spawn(this.config.exePath, args, spawnOptions);
      } catch (err) {
        const e = err as NodeJS.ErrnoException;
        this.lastError = `启动 MetaFacture 失败: ${e.message}`;
        this.setState('error');
        throw new Error(this.lastError);
      }
      child.on('error', (err: NodeJS.ErrnoException) => {
        procState.spawnError = err;
        launcherLog.error(`子进程错误: ${err.code || ''} ${err.message}`);
      });
      child.on('exit', (code) => {
        procState.exitedEarly = code ?? -1;
        launcherLog.warn(`MetaFacture 启动进程退出，code=${code}`);
      });
      this.pid = child.pid ?? null;
      child.unref();
    }

    const readyTimeout = this.deps.readyTimeoutMs ?? READY_TIMEOUT_MS;
    const readyPoll = this.deps.readyPollMs ?? READY_POLL_MS;
    const start = Date.now();
    let lastErrorText = '';
    while (Date.now() - start < readyTimeout) {
      if (procState.spawnError) {
        const e = procState.spawnError;
        if (e.code === 'ELEVATION_REQUIRED' || e.code === 'EACCES' || e.code === 'EPERM') {
          this.lastError =
            '无法启动 MetaFacture：系统拒绝以当前权限创建进程（需要管理员权限）。请以管理员身份重启 MCP 客户端，或手动启动 MetaFacture 后调用 attach_metafacture 接管（会自动注册一键工具栏命令）。';
          this.setState('error');
          throw new ElevationRequiredError(this.lastError);
        }
        this.lastError = `启动 MetaFacture 失败: ${e.message}`;
        this.setState('error');
        throw new Error(this.lastError);
      }
      if (await this.ipcClient.isReady()) {
        const ready = readJsonFile<ReadySignal>(path.join(this.ipcDir, 'ready.signal'));
        if (ready && typeof ready.pid === 'number' && ready.pid > 0) {
          this.pid = ready.pid;
        }
        this.startedAt = Date.now();
        this.lastError = null;
        this.setState('ready');
        this.startHealthMonitor();
        launcherLog.info(`MetaFacture 已就绪（PID ${this.pid}，耗时 ${((Date.now() - start) / 1000).toFixed(1)}s）`);
        return;
      }
      // watcher 在导入 scriptengine 之前就写了 ready.signal；若随后记录了 FATAL，提前报错
      try {
        lastErrorText = fs.readFileSync(path.join(this.ipcDir, 'watcher_error.txt'), 'utf-8');
        if (lastErrorText.includes('FATAL')) {
          break;
        }
      } catch {
        // 还没有 watcher_error.txt
      }
      if (procState.exitedEarly !== null) {
        break;
      }
      await new Promise((r) => setTimeout(r, readyPoll));
    }

    const detail = lastErrorText ? `\nwatcher_error.txt:\n${lastErrorText.trim().slice(0, 2000)}` : '';
    this.lastError = `等待 MetaFacture watcher 就绪超时（${readyTimeout}ms）${procState.exitedEarly !== null ? `，启动进程已退出（code ${procState.exitedEarly}）` : ''}${detail}`;
    this.setState('error');
    throw new Error(this.lastError);
  }

  private startHealthMonitor(): void {
    this.stopHealthMonitor();
    const interval = this.deps.healthIntervalMs ?? HEALTH_CHECK_INTERVAL_MS;
    this.healthTimer = setInterval(() => {
      if (this.state !== 'ready' || this.pid === null) return;
      if (!this.isPidAlive(this.pid)) {
        launcherLog.warn(`MetaFacture 进程 ${this.pid} 已退出`);
        this.stopHealthMonitor();
        this.lastError = 'MetaFacture 进程意外退出';
        this.pid = null;
        this.setState('error');
      }
    }, interval);
    if (typeof this.healthTimer.unref === 'function') this.healthTimer.unref();
  }

  private stopHealthMonitor(): void {
    if (this.healthTimer) {
      clearInterval(this.healthTimer);
      this.healthTimer = null;
    }
  }

  /** 查询当前工程的未保存状态；失败返回 null（未知，按未保存处理）。 */
  private async queryUnsavedProjects(): Promise<Array<{ path: string; dirty: boolean }> | null> {
    const script = [
      'import scriptengine as _se, json as _json',
      'try:',
      '    _p = _se.projects.primary',
      'except Exception:',
      '    _p = None',
      'if _p is None:',
      '    print("###MF_PROJECTS###" + _json.dumps([]))',
      'else:',
      '    try:',
      '        _d = bool(_p.dirty)',
      '    except Exception:',
      '        _d = True',
      '    try:',
      '        _path = _p.path',
      '    except Exception:',
      '        _path = ""',
      '    print("###MF_PROJECTS###" + _json.dumps([{"path": _path, "dirty": _d}]))',
    ].join('\n');
    try {
      const res = await this.executeScript(script);
      const m = /###MF_PROJECTS###(\[.*\])/.exec(res.output);
      if (m) return JSON.parse(m[1]) as Array<{ path: string; dirty: boolean }>;
    } catch (err) {
      launcherLog.debug(`查询未保存工程失败: ${(err as Error).message}`);
    }
    return null;
  }

  private async savePrimaryProject(): Promise<void> {
    const res = await this.executeScript(
      [
        'import scriptengine as _se',
        '_p = _se.projects.primary',
        'if _p is not None:',
        '    _p.save()',
        'print("###MF_SAVED###")',
      ].join('\n')
    );
    if (!res.success) {
      throw new Error(`保存工程失败: ${res.error || res.output}`);
    }
  }

  private waitForPidExit(pid: number, timeoutMs: number): Promise<boolean> {
    return new Promise((resolve) => {
      const start = Date.now();
      const tick = () => {
        if (!pidAlive(pid)) return resolve(true);
        if (Date.now() - start >= timeoutMs) return resolve(false);
        setTimeout(tick, 200);
      };
      tick();
    });
  }

  /**
   * 关闭 MetaFacture（默认连 attach 会话也关闭进程；closeWindow=false 时仅断开 watcher）。
   * unsaved（默认 'ask'）：遇到未保存工程时 'ask' 抛出 DecisionNeededError，
   * 'save' 先保存再关，'discard' 不保存直接关，'keep-open' 不做任何关闭动作。
   */
  async shutdown(opts: { unsavedChanges?: UnsavedChoice; closeWindow?: boolean } = {}): Promise<{ message: string }> {
    const choice: UnsavedChoice = opts.unsavedChanges ?? 'ask';
    const closeWindow = opts.closeWindow !== false;
    if (choice === 'keep-open') {
      return { message: '按 keep-open 处理：MetaFacture 保持打开，watcher 会话保留，下次启动可直接接管。' };
    }
    if (this.state !== 'ready' || !this.ipcClient) {
      // 没有可用的 watcher（例如上次启动失败或窗口卡死）：直接查找并结束本机 MetaFacture 进程，
      // 让 MCP 自己也能清理遗留实例，不需要用户去任务管理器结束进程。
      const running = this.deps.findRunning();
      if (running.length === 0) {
        this.setState('stopped');
        return { message: 'MetaFacture 当前没有正在运行的实例。' };
      }
      if (choice === 'ask') {
        throw new DecisionNeededError(
          `检测到 ${running.length} 个未被当前 MCP 接管的 MetaFacture 进程（PID: ${running.map((p) => p.pid).join(', ')}）；无法读取未保存状态。请带上 unsavedChanges:'discard' 重新调用 shutdown_metafacture 强制关闭，或先 attach_metafacture 接管。`
        );
      }
      const pids = running.map((p) => p.pid);
      // 先试普通 taskkill（同权限进程），失败的再统一走一次 UAC 结束。
      let alive: number[] = [];
      for (const p of pids) {
        if (process.platform === 'win32') {
          try {
            execFileSync('taskkill', ['/F', '/PID', String(p)], { timeout: 5000, stdio: 'ignore' });
          } catch {
            // 管理员权限进程会失败，下面走 UAC
          }
        }
        if (pidAlive(p)) alive.push(p);
      }
      if (alive.length > 0 && process.platform === 'win32') {
        const afterWmi: number[] = [];
        for (const p of alive) {
          if (!this.killViaWmi(p) && pidAlive(p)) afterWmi.push(p);
        }
        alive = afterWmi;
      }
      if (alive.length > 0 && process.platform === 'win32') {
        this.killElevatedViaUac(alive);
        alive = alive.filter((p) => pidAlive(p));
      }
      if (alive.length > 0) {
        const msg = `无法关闭 MetaFacture 进程（PID: ${alive.join(', ')}）：管理员权限提权被取消或系统拒绝结束进程。`;
        this.lastError = msg;
        throw new Error(msg);
      }
      this.resetState('stopped');
      return { message: `MetaFacture 已关闭（PID ${pids.join(', ')}）。` };
    }

    const pid = this.pid;
    const attached = this.attached;
    const dir = this.ipcDir;
    const projects = await this.queryUnsavedProjects();
    const unknown = projects === null;
    const dirty = unknown || projects.some((p) => p.dirty);
    if (dirty && choice === 'ask') {
      const list = unknown
        ? '（无法确定当前工程的保存状态，按未保存处理）'
        : projects.filter((p) => p.dirty).map((p) => `  - ${p.path || '(未命名工程)'}`).join('\n');
      throw new DecisionNeededError(
        [
          'MetaFacture 中有未保存的工程，未执行关闭：',
          list,
          '',
          '请询问用户后带上参数重新调用 shutdown_metafacture：',
          "  unsavedChanges: 'save'（保存后关闭）| 'discard'（放弃修改直接关闭）| 'keep-open'（保持打开，仅保留会话）",
        ].join('\n')
      );
    }
    if (dirty && choice === 'save') {
      await this.savePrimaryProject();
    }

    this.setState('stopping');

    if (attached && !closeWindow) {
      // 用户显式要求仅断开 watcher，保持 MetaFacture 窗口打开
      try {
        await this.ipcClient.sendTerminate();
      } catch (err) {
        launcherLog.warn(`发送终止信号失败: ${(err as Error).message}`);
      }
      if (pid !== null) await this.waitForPidExit(pid, 2_000);
      this.stopHealthMonitor();
      try {
        if (dir) fs.rmSync(dir, { recursive: true, force: true });
      } catch {
        // 忽略
      }
      this.resetState('stopped');
      return { message: `已从 MetaFacture（PID ${pid}）断开，MetaFacture 保持打开。` };
    }

    // 不管 attach 还是本服务启动的实例：通过 watcher 的 close.signal 在原进程内退出
    // （MetaFacture 是管理员进程，普通权限的 MCP 不能 taskkill 它，但进程内退出无需权限）
    if (dir) {
      try {
        fs.writeFileSync(path.join(dir, 'close.signal'), '');
      } catch (err) {
        launcherLog.warn(`写入关闭信号失败: ${(err as Error).message}`);
      }
    }

    const shutdownWait = Math.max(this.deps.shutdownWaitMs ?? SHUTDOWN_WAIT_MS, 6_000);
    let exited = pid !== null ? await this.waitForPidExit(pid, shutdownWait) : true;
    if (!exited && pid !== null) {
      launcherLog.warn(`PID ${pid} 未在 ${shutdownWait}ms 内退出，尝试 taskkill（正常关闭）`);
      try {
        execFileSync('taskkill', ['/PID', String(pid)], { timeout: 5000, stdio: 'ignore' });
      } catch {
        // 继续等待/强杀
      }
      exited = await this.waitForPidExit(pid, 2000);
    }
    if (!exited && pid !== null) {
      launcherLog.warn(`PID ${pid} 仍未退出，强制结束`);
      try {
        execFileSync('taskkill', ['/F', '/PID', String(pid)], { timeout: 5000, stdio: 'ignore' });
      } catch {
        // 进程是管理员权限时普通 taskkill 会 Access denied，下面走 UAC
      }
      exited = await this.waitForPidExit(pid, 2000);
    }
    if (!exited && pid !== null && process.platform === 'win32') {
      launcherLog.warn(`PID ${pid} 仍未退出，尝试通过 WMI 结束`);
      if (this.killViaWmi(pid)) exited = await this.waitForPidExit(pid, 2000);
    }
    if (!exited && pid !== null && process.platform === 'win32') {
      launcherLog.warn(`PID ${pid} 仍存活，通过 UAC 结束`);
      try {
        this.killElevatedViaUac(pid);
      } catch (err) {
        launcherLog.warn(`UAC 结束进程失败: ${(err as Error).message}`);
      }
      exited = await this.waitForPidExit(pid, 3000);
    }
    if (!exited && pid !== null) {
      const msg = `无法关闭 MetaFacture（PID ${pid}）：watcher 未响应 close.signal，且系统拒绝结束该进程（可能需要管理员权限）。`;
      this.lastError = msg;
      this.setState('error');
      throw new Error(msg);
    }

    // 进程强制退出时可能残留工程的 .~u 锁文件；仅清理内容包含该 PID 的锁文件
    if (projects && pid !== null) {
      for (const p of projects) {
        if (!p.path) continue;
        const lockPath = p.path + '.~u';
        try {
          if (fs.existsSync(lockPath)) {
            const content = fs.readFileSync(lockPath, 'utf-8');
            if (content.includes(String(pid))) fs.unlinkSync(lockPath);
          }
        } catch {
          // 忽略锁文件清理失败
        }
      }
    }

    this.stopHealthMonitor();
    try {
      if (dir) fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // 忽略
    }
    this.resetState('stopped');
    return { message: `MetaFacture 已关闭（PID ${pid}）。` };
  }

  private resetState(state: MetaFactureState): void {
    this.pid = null;
    this.sessionId = null;
    this.ipcDir = null;
    this.ipcClient = null;
    this.startedAt = null;
    this.adopted = false;
    this.attached = false;
    this.setState(state);
  }

  /** 服务退出时调用（keepAlive=true 时什么都不做，让下次会话接管）。 */
  async dispose(keepAlive: boolean): Promise<void> {
    if (keepAlive) return;
    if (this.state !== 'ready') return;
    try {
      const projects = await this.queryUnsavedProjects();
      const dirty = projects === null || projects.some((p) => p.dirty);
      if (dirty) {
        launcherLog.info('服务退出：存在未保存工程，保留 MetaFacture 打开');
        return;
      }
      await this.shutdown({ unsavedChanges: 'discard' });
    } catch (err) {
      launcherLog.warn(`退出清理失败: ${(err as Error).message}`);
    }
  }
}