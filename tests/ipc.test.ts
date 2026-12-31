import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { IpcClient, lastProgressStage } from '../src/ipc';
import { MockWatcher } from './helpers/mock-watcher';

describe('IpcClient 文件 IPC', () => {
  let baseDir: string;
  let client: IpcClient;
  let watcher: MockWatcher;

  beforeEach(async () => {
    baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mf_ipc_'));
    client = new IpcClient({
      baseDir,
      commandTimeoutMs: 2000,
      pollIntervalMs: 20,
      maxPollIntervalMs: 60,
      deleteResultAfterRead: true,
    });
    await client.ensureDirectories();
    watcher = new MockWatcher({ dir: baseDir, pid: process.pid });
  });

  afterEach(() => {
    watcher.stop();
    try {
      fs.rmSync(baseDir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  });

  it('目录创建与 ready 检测', async () => {
    expect(fs.existsSync(path.join(baseDir, 'commands'))).toBe(true);
    expect(fs.existsSync(path.join(baseDir, 'results'))).toBe(true);
    expect(await client.isReady()).toBe(false);
    watcher.start();
    expect(await client.isReady()).toBe(true);
  });

  it('发送命令并拿到成功结果，同时清理命令/结果文件', async () => {
    watcher.start();
    const res = await client.sendCommand('print("hello")\n');
    expect(res.success).toBe(true);
    expect(res.output).toContain('SCRIPT_SUCCESS');
    expect(res.requestId).toBeTruthy();
    expect(fs.readdirSync(path.join(baseDir, 'commands'))).toEqual([]);
    expect(fs.readdirSync(path.join(baseDir, 'results'))).toEqual([]);
  });

  it('把脚本错误原样透传', async () => {
    watcher = new MockWatcher({
      dir: baseDir,
      pid: process.pid,
      respond: () => ({ success: false, output: 'boom\nSCRIPT_ERROR: boom', error: '脚本失败' }),
    });
    watcher.start();
    const res = await client.sendCommand('raise Exception("boom")');
    expect(res.success).toBe(false);
    expect(res.error).toBe('脚本失败');
    expect(res.output).toContain('SCRIPT_ERROR');
  });

  it('超时抛错（watcher 不响应）', async () => {
    const fast = new IpcClient({
      baseDir,
      commandTimeoutMs: 250,
      pollIntervalMs: 20,
      maxPollIntervalMs: 40,
      deleteResultAfterRead: true,
    });
    await expect(fast.sendCommand('print("no watcher")')).rejects.toThrow(/超时/);
  });

  it('abortWhen 触发时立即放弃等待', async () => {
    let flag = false;
    const p = client.sendCommand('print("abort")', 5000, { abortWhen: () => flag });
    setTimeout(() => {
      flag = true;
    }, 100);
    await expect(p).rejects.toThrow(/已放弃/);
  });

  it('并发 sendCommand 被互斥锁串行化：任何时刻 commands/ 下最多 1 条命令', async () => {
    watcher.start();
    const p1 = client.sendCommand('print("first")');
    const p2 = client.sendCommand('print("second")');
    await new Promise((r) => setTimeout(r, 15));
    const pending = fs.readdirSync(path.join(baseDir, 'commands')).filter((f) => f.endsWith('.command.json'));
    expect(pending.length).toBeLessThanOrEqual(1);
    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1.success && r2.success).toBe(true);
  });

  it('lastProgressStage 解析最近一次进度阶段', () => {
    const progress = path.join(baseDir, 'x.progress');
    fs.writeFileSync(progress, '1710000000.1 project open\n1710000001.5 build\n');
    expect(lastProgressStage(progress)).toBe('build');
    expect(lastProgressStage(path.join(baseDir, 'missing.progress'))).toBe('');
  });
});