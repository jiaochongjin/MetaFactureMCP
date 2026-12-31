/**
 * 基于文件的 IPC 传输层。
 * Node.js 写入 <sessionId>/commands/<requestId>.py 和 .command.json，
 * MetaFacture 内的 watcher.py 轮询并执行，把结果写到 results/<requestId>.result.json。
 * 所有命令通过异步互斥锁串行执行（ScriptEngine 不是线程安全的）。
 */

import * as fs from 'fs';
import * as path from 'path';
import { v4 as uuidv4 } from 'uuid';
import { IpcConfig, IpcResult, IpcCommand, RequestId } from './types';
import { ipcLog } from './logger';

/**
 * 每个命令脚本前都会注入的 Python 前导代码：
 *  1. mcp_progress(stage)：向进度文件追加一行，等待超时从最近一次进度重新计时；
 *  2. 修补 CODESYS/MetaFacture 自带 IronPython 2.7 json 库在 ensure_ascii=True 时
 *     遇到 U+0080..U+00FF 字符会抛 UnicodeDecodeError 的问题（改为 ensure_ascii=False
 *     并自行转义为 ASCII）。
 * 同时兼容 IronPython 2.7 与 CPython 3。
 */
export function progressPreamble(progressFile: string): string {
  return [
    `MCP_PROGRESS_FILE = r'${progressFile.replace(/'/g, "\\'")}'`,
    'def mcp_progress(stage):',
    '    try:',
    '        import time as _mcp_time',
    "        _f = open(MCP_PROGRESS_FILE, 'a')",
    "        _f.write('%.1f %s\\n' % (_mcp_time.time(), stage))",
    '        _f.close()',
    '    except Exception:',
    '        pass',
    '',
    '',
    'def _mcp_install_safe_json():',
    '    import json as _json',
    "    if getattr(_json, '_mcp_safe_dumps', False):",
    '        return',
    '    _orig = _json.dumps',
    '    def _ascii(text):',
    '        out = []',
    '        for ch in text:',
    '            code = ord(ch)',
    '            if code < 0x7F:',
    '                out.append(ch)',
    '            elif code > 0xFFFF:',
    '                code -= 0x10000',
    "                out.append('\\\\u%04x\\\\u%04x' % (0xD800 + (code >> 10), 0xDC00 + (code & 0x3FF)))",
    '            else:',
    "                out.append('\\\\u%04x' % code)",
    "        return ''.join(out)",
    '    def _safe_dumps(obj, *args, **kwargs):',
    "        if args or not kwargs.get('ensure_ascii', True):",
    '            return _orig(obj, *args, **kwargs)',
    "        kwargs['ensure_ascii'] = False",
    '        return _ascii(_orig(obj, **kwargs))',
    '    _json.dumps = _safe_dumps',
    '    _json._mcp_safe_dumps = True',
    '',
    '',
    'try:',
    '    _mcp_install_safe_json()',
    'except Exception:',
    '    pass',
    '',
    '',
  ].join('\n');
}

/** 读取进度文件最后一行中的阶段名；没有则返回空串。 */
export function lastProgressStage(progressFile: string): string {
  try {
    const lines = fs.readFileSync(progressFile, 'utf-8').trim().split(/\r?\n/);
    const last = lines[lines.length - 1] ?? '';
    return last.replace(/^[0-9.]+\s+/, '');
  } catch {
    return '';
  }
}

export const DEFAULT_IPC_CONFIG: Omit<IpcConfig, 'baseDir'> = {
  // 首次打开工程（ensure_project_open）可能较慢，默认给足 180 秒。
  commandTimeoutMs: 180_000,
  // 低延迟轮询：脚本通常 20-80ms 完成，8ms 起步、32ms 封顶，避免旧版 100→1000ms 退避把单次调用拖到 300ms 以上。
  pollIntervalMs: 8,
  maxPollIntervalMs: 32,
  deleteResultAfterRead: true,
};

/** 串行化命令执行的异步互斥锁。 */
class AsyncMutex {
  private _queue: Array<() => void> = [];
  private _locked = false;

  async acquire(): Promise<void> {
    if (!this._locked) {
      this._locked = true;
      return;
    }
    return new Promise<void>((resolve) => {
      this._queue.push(resolve);
    });
  }

  release(): void {
    if (this._queue.length > 0) {
      const next = this._queue.shift()!;
      next();
    } else {
      this._locked = false;
    }
  }
}

/** 原子写入：先写 .tmp + fsync，再 rename 覆盖。 */
async function atomicWrite(filePath: string, content: string): Promise<void> {
  const tmpPath = filePath + '.tmp';
  const fd = fs.openSync(tmpPath, 'w');
  try {
    fs.writeSync(fd, content, undefined, 'utf-8');
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmpPath, filePath);
}

export class IpcClient {
  private config: IpcConfig;
  private mutex = new AsyncMutex();
  private commandsDir: string;
  private resultsDir: string;

  constructor(config: IpcConfig) {
    this.config = config;
    this.commandsDir = path.join(config.baseDir, 'commands');
    this.resultsDir = path.join(config.baseDir, 'results');
  }

  /** 创建 commands/ 与 results/ 目录。 */
  async ensureDirectories(): Promise<void> {
    fs.mkdirSync(this.commandsDir, { recursive: true });
    fs.mkdirSync(this.resultsDir, { recursive: true });
    ipcLog.debug(`IPC 目录已创建: ${this.config.baseDir}`);
  }

  /** watcher 是否已写入 ready.signal。 */
  async isReady(): Promise<boolean> {
    return fs.existsSync(path.join(this.config.baseDir, 'ready.signal'));
  }

  /** 写入 terminate.signal 请求 watcher 优雅退出。 */
  async sendTerminate(): Promise<void> {
    const signalPath = path.join(this.config.baseDir, 'terminate.signal');
    await atomicWrite(signalPath, JSON.stringify({ timestamp: Date.now() }));
    ipcLog.info('已发送终止信号');
  }

  /** 投递一条脚本命令并等待结果（串行）。abortWhen 返回 true 时立即放弃等待。 */
  async sendCommand(
    scriptContent: string,
    timeoutMs?: number,
    opts: { abortWhen?: () => boolean } = {}
  ): Promise<IpcResult> {
    await this.mutex.acquire();
    try {
      return await this._sendCommandInternal(scriptContent, timeoutMs, opts);
    } finally {
      this.mutex.release();
    }
  }

  private async _sendCommandInternal(
    scriptContent: string,
    timeoutMs?: number,
    opts: { abortWhen?: () => boolean } = {}
  ): Promise<IpcResult> {
    const requestId: RequestId = uuidv4();
    const timeout = Math.max(timeoutMs ?? 0, this.config.commandTimeoutMs);
    const scriptFileName = `${requestId}.py`;
    const commandFileName = `${requestId}.command.json`;
    const resultFileName = `${requestId}.result.json`;

    const scriptPath = path.join(this.commandsDir, scriptFileName);
    const commandPath = path.join(this.commandsDir, commandFileName);
    const resultPath = path.join(this.resultsDir, resultFileName);
    const progressPath = path.join(this.resultsDir, `${requestId}.progress`);

    ipcLog.debug(`发送命令 ${requestId}`);

    // 1. 先写 UTF-8 脚本文件（fsync）
    await atomicWrite(scriptPath, progressPreamble(progressPath) + scriptContent);

    // 2. 再写 .command.json 触发 watcher
    const command: IpcCommand = {
      requestId,
      scriptPath,
      timestamp: Date.now(),
    };
    await atomicWrite(commandPath, JSON.stringify(command));

    // 3. 轮询结果，间隔指数退避；超时从最近一次进度重新计时
    let startTime = Date.now();
    let pollInterval = this.config.pollIntervalMs;
    let progressSize = -1;

    while (Date.now() - startTime < timeout) {
      try {
        const size = fs.statSync(progressPath).size;
        if (size !== progressSize) {
          progressSize = size;
          startTime = Date.now();
          ipcLog.debug(`命令 ${requestId} 进度: ${lastProgressStage(progressPath)}`);
        }
      } catch {
        // 暂无进度
      }
      if (fs.existsSync(resultPath)) {
        const result = await this._readResultWithRetry(resultPath, requestId);
        if (result) {
          if (this.config.deleteResultAfterRead) {
            try {
              fs.unlinkSync(resultPath);
            } catch {
              // 清理失败忽略
            }
          }
          try {
            fs.unlinkSync(progressPath);
          } catch {
            // 没有进度文件
          }
          ipcLog.debug(`命令 ${requestId} 完成: success=${result.success}`);
          return result;
        }
      }

      if (opts.abortWhen?.()) {
        this._cleanupCommandFiles(requestId);
        throw new Error(`命令 ${requestId} 已放弃：MetaFacture 进程已退出`);
      }

      await this._sleep(pollInterval);
      pollInterval = Math.min(pollInterval * 2, this.config.maxPollIntervalMs);
    }

    this._cleanupCommandFiles(requestId);
    const stage = lastProgressStage(progressPath);
    try {
      fs.unlinkSync(progressPath);
    } catch {
      // 没有进度文件
    }

    throw new Error(
      `命令 ${requestId} 等待结果超时（${timeout}ms）` +
        (stage ? `（已在阶段 "${stage}" 停滞 ${timeout}ms）` : '')
    );
  }

  /** 读取结果文件；遇到半写入 JSON 时最多重试 3 次。 */
  private async _readResultWithRetry(
    resultPath: string,
    requestId: string
  ): Promise<IpcResult | null> {
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const content = fs.readFileSync(resultPath, 'utf-8');
        const result: IpcResult = JSON.parse(content);
        if (result.requestId === requestId) {
          return result;
        }
        ipcLog.warn(`结果文件 requestId 不匹配: 期望 ${requestId}，实际 ${result.requestId}`);
        return null;
      } catch (err) {
        if (attempt < 2) {
          ipcLog.debug(`第 ${attempt + 1} 次读取结果失败，10ms 后重试: ${err}`);
          await this._sleep(10);
        } else {
          ipcLog.warn(`连续 3 次读取结果失败 ${requestId}: ${err}`);
          return null;
        }
      }
    }
    return null;
  }

  private _cleanupCommandFiles(requestId: string): void {
    const scriptPath = path.join(this.commandsDir, `${requestId}.py`);
    const commandPath = path.join(this.commandsDir, `${requestId}.command.json`);
    try {
      if (fs.existsSync(scriptPath)) fs.unlinkSync(scriptPath);
    } catch {
      // 忽略
    }
    try {
      if (fs.existsSync(commandPath)) fs.unlinkSync(commandPath);
    } catch {
      // 忽略
    }
  }

  /** 删除整个会话目录。 */
  async cleanup(): Promise<void> {
    try {
      fs.rmSync(this.config.baseDir, { recursive: true, force: true });
      ipcLog.info(`会话目录已清理: ${this.config.baseDir}`);
    } catch (err) {
      ipcLog.warn(`清理会话目录失败: ${err}`);
    }
  }

  private _sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }
}