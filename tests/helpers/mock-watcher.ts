/**
 * 测试用的“假 watcher”：在 Node 进程内模拟 MetaFacture 的 watcher.py 文件 IPC 协议。
 * 只实现测试需要的部分：轮询 commands/、执行 respond 回调、写 results/<id>.result.json、响应 terminate.signal。
 */

import * as fs from 'fs';
import * as path from 'path';
import { spawn, ChildProcess } from 'child_process';

export interface MockRespondResult {
  success: boolean;
  output: string;
  error?: string;
}

export interface MockWatcherOptions {
  dir: string;
  pid: number;
  /** 默认返回 SCRIPT_SUCCESS；可自定义。 */
  respond?: (script: string) => MockRespondResult;
  /** 看到 terminate.signal 时调用（通常用于结束伪装进程）。 */
  onTerminate?: () => void;
  /** 看到 close.signal 时调用；未提供时复用 onTerminate。 */
  onClose?: () => void;
}

export class MockWatcher {
  private timer: NodeJS.Timeout | null = null;
  private terminated = false;
  private closed = false;

  constructor(private opts: MockWatcherOptions) {}

  /** 写入 ready.signal 并开始轮询。 */
  start(): void {
    const { dir } = this.opts;
    fs.mkdirSync(path.join(dir, 'commands'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'results'), { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'ready.signal'),
      JSON.stringify({
        version: '1.0.0-mock',
        pid: this.opts.pid,
        ipc_dir: dir,
        timestamp: Date.now() / 1000,
      })
    );
    this.timer = setInterval(() => this.tick(), 25);
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  private tick(): void {
    const { dir, pid } = this.opts;
    try {
      if (!this.closed && fs.existsSync(path.join(dir, 'close.signal'))) {
        this.closed = true;
        (this.opts.onClose ?? this.opts.onTerminate)?.();
      }
      if (!this.terminated && fs.existsSync(path.join(dir, 'terminate.signal'))) {
        this.terminated = true;
        this.opts.onTerminate?.();
      }
      const commandsDir = path.join(dir, 'commands');
      if (!fs.existsSync(commandsDir)) return;
      const files = fs
        .readdirSync(commandsDir)
        .filter((f) => f.endsWith('.command.json'))
        .sort();
      if (files.length === 0) return;
      const cmdFile = path.join(commandsDir, files[0]);
      const command = JSON.parse(fs.readFileSync(cmdFile, 'utf-8')) as {
        requestId: string;
        scriptPath: string;
      };
      let script = '';
      try {
        script = fs.readFileSync(command.scriptPath, 'utf-8');
      } catch {
        script = '';
      }
      const respond =
        this.opts.respond ??
        ((script: string) => {
          if (script.includes('MCP_PONG')) return { success: true, output: 'MCP_PONG\nSCRIPT_SUCCESS' };
          if (script.includes('###MF_PROJECTS###')) {
            return { success: true, output: '###MF_PROJECTS###[]\nSCRIPT_SUCCESS' };
          }
          return { success: true, output: 'SCRIPT_SUCCESS: mock ok\n' };
        });
      const r = respond(script);
      const result = {
        requestId: command.requestId,
        success: r.success,
        output: r.output,
        error: r.error ?? '',
        timestamp: Date.now() / 1000,
      };
      const resultPath = path.join(dir, 'results', `${command.requestId}.result.json`);
      const tmpPath = resultPath + '.tmp';
      fs.writeFileSync(tmpPath, JSON.stringify(result));
      fs.renameSync(tmpPath, resultPath);
      // 模拟 watcher 清理命令文件
      try {
        fs.unlinkSync(cmdFile);
      } catch {
        /* ignore */
      }
      try {
        fs.unlinkSync(command.scriptPath);
      } catch {
        /* ignore */
      }
    } catch {
      // 轮询过程中的瞬时错误忽略，下一 tick 重试
    }
  }
}

/** 启动一个只用来占位的 Node 子进程（模拟常驻的 MetaFacture 进程）。 */
export function spawnSleeper(): ChildProcess {
  return spawn(process.execPath, ['-e', 'setInterval(()=>{}, 1000)'], { stdio: 'ignore', windowsHide: true });
}

/** 需要时把子进程干掉。 */
export function killSleeper(child: ChildProcess | null | undefined): void {
  if (!child || child.killed) return;
  try {
    child.kill();
  } catch {
    /* ignore */
  }
}