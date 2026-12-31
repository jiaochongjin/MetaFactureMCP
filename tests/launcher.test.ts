import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { spawn, ChildProcess } from 'child_process';
import {
  MetaFactureLauncher,
  ElevationRequiredError,
  DecisionNeededError,
  pidAlive,
  LauncherDeps,
} from '../src/launcher';
import { buildAttachScript, writeAttachScript } from '../src/attach';
import { MockWatcher, spawnSleeper, killSleeper } from './helpers/mock-watcher';

const FAKE_EXE = 'C:\\FakeMetaFacture\\CODESYS\\Common\\MetaFacture.exe';

interface Fixture {
  baseDir: string;
  launcher: MetaFactureLauncher;
  watchers: MockWatcher[];
  children: ChildProcess[];
}

function makeLauncher(
  baseDir: string,
  overrides: {
    findRunning?: LauncherDeps['findRunning'];
    isElevated?: LauncherDeps['isElevated'];
    spawnProcess?: LauncherDeps['spawnProcess'];
    spawnElevatedProcess?: LauncherDeps['spawnElevatedProcess'];
    elevatedKillProcess?: LauncherDeps['elevatedKillProcess'];
  } = {}
): MetaFactureLauncher {
  const exePath = path.join(baseDir, 'FakeMetaFacture', 'CODESYS', 'Common', 'MetaFacture.exe');
  fs.mkdirSync(path.dirname(exePath), { recursive: true });
  fs.writeFileSync(exePath, 'MZ-fake');
  return new MetaFactureLauncher(
    { exePath, profileName: 'CODESYS V3.5 SP18 Patch 88', workspaceDir: baseDir, timeoutMs: 2000 },
    {
      sessionBaseDir: baseDir,
      isElevated: overrides.isElevated ?? (() => true),
      findRunning: overrides.findRunning ?? (() => []),
      readyTimeoutMs: 3000,
      readyPollMs: 40,
      healthIntervalMs: 60_000,
      adoptPingTimeoutMs: 1500,
      shutdownWaitMs: 1500,
      spawnProcess: overrides.spawnProcess,
      spawnElevatedProcess: overrides.spawnElevatedProcess,
      elevatedKillProcess: overrides.elevatedKillProcess,
    }
  );
}

describe('MetaFactureLauncher', () => {
  let baseDir: string;
  let watchers: MockWatcher[] = [];
  let children: ChildProcess[] = [];

  beforeEach(() => {
    baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mf_launcher_'));
    watchers = [];
    children = [];
  });

  afterEach(() => {
    for (const w of watchers) w.stop();
    for (const c of children) killSleeper(c);
    try {
      fs.rmSync(baseDir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  });

  it('pidAlive：当前进程存活，明显不存在的 pid 不存活', () => {
    expect(pidAlive(process.pid)).toBe(true);
    expect(pidAlive(999999)).toBe(false);
    expect(pidAlive(0)).toBe(false);
  });

  it('接管已有会话：tryAdoptExistingSessions → executeScript 可用', async () => {
    const child = spawnSleeper();
    children.push(child);
    const dir = path.join(baseDir, 'old-session');
    const watcher = new MockWatcher({ dir, pid: child.pid as number });
    watchers.push(watcher);
    watcher.start();

    const launcher = makeLauncher(baseDir, { findRunning: () => [{ pid: child.pid as number, exePath: FAKE_EXE }] });
    const adopted = await launcher.tryAdoptExistingSessions();
    expect(adopted).toBe(true);
    const st = launcher.getStatus();
    expect(st.state).toBe('ready');
    expect(st.adopted).toBe(true);
    expect(st.attached).toBe(false);
    expect(st.pid).toBe(child.pid);

    const res = await launcher.executeScript('print("from adopted")');
    expect(res.success).toBe(true);
    // 接管后应写入自己的 owner.json
    const owner = JSON.parse(fs.readFileSync(path.join(dir, 'owner.json'), 'utf-8'));
    expect(owner.serverPid).toBe(process.pid);
  });

  it('owned by 存活的其他 MCP 服务的会话不会被接管', async () => {
    const child = spawnSleeper();
    children.push(child);
    const dir = path.join(baseDir, 'busy-session');
    const watcher = new MockWatcher({ dir, pid: child.pid as number });
    watchers.push(watcher);
    watcher.start();
    // 用另一个存活进程（sleeper2）冒充 owner
    const ownerChild = spawnSleeper();
    children.push(ownerChild);
    fs.writeFileSync(path.join(dir, 'owner.json'), JSON.stringify({ serverPid: ownerChild.pid }));

    const launcher = makeLauncher(baseDir);
    expect(await launcher.tryAdoptExistingSessions()).toBe(false);
    expect(launcher.getStatus().state).toBe('stopped');
  });

  it('未提升权限时 launch() 自动通过 UAC 自行拉起 MetaFacture', async () => {
    let elevatedCalled = false;
    let spawned: ChildProcess | null = null;
    const spawnElevatedProcess = (_exe: string, args: string[]) => {
      elevatedCalled = true;
      const watcherPath = args.find((a) => a.startsWith('--runscript='))!.slice('--runscript='.length);
      const dir = path.dirname(watcherPath);
      const child = spawnSleeper();
      spawned = child;
      children.push(child);
      const watcher = new MockWatcher({ dir, pid: child.pid as number, onTerminate: () => child.kill() });
      watchers.push(watcher);
      watcher.start();
    };
    const launcher = makeLauncher(baseDir, { isElevated: () => false, spawnElevatedProcess });
    await launcher.launch();
    expect(elevatedCalled).toBe(true);
    const st = launcher.getStatus();
    expect(st.state).toBe('ready');
    expect(st.adopted).toBe(false);
    expect(st.pid).toBe(spawned!.pid);
    await launcher.shutdown({ unsavedChanges: 'discard' });
    expect(launcher.getStatus().state).toBe('stopped');
  });

  it('launch()：通过注入的 spawnProcess 模拟启动流程 → ready → 有未保存工程时 ask 拒绝 → discard 关闭', async () => {
    let spawned: ChildProcess | null = null;
    let sessionDirFromArgs = '';
    let dirty = true;

    const spawnProcess = (_exe: string, args: string[]) => {
      const runscriptArg = args.find((a) => a.startsWith('--runscript='));
      expect(runscriptArg).toBeTruthy();
      const watcherPath = runscriptArg!.slice('--runscript='.length);
      sessionDirFromArgs = path.dirname(watcherPath);
      // 模拟 watcher.py 被真实写入
      expect(fs.existsSync(watcherPath)).toBe(true);
      expect(fs.readFileSync(watcherPath, 'utf-8')).toContain('IPC_BASE_DIR = r"');

      const child = spawnSleeper();
      spawned = child;
      children.push(child);
      const watcher = new MockWatcher({
        dir: sessionDirFromArgs,
        pid: child.pid as number,
        respond: (script) => {
          if (script.includes('###MF_PROJECTS###')) {
            const payload = dirty ? [{ path: 'C:\\work\\demo.project', dirty: true }] : [{ path: 'C:\\work\\demo.project', dirty: false }];
            return { success: true, output: `###MF_PROJECTS###${JSON.stringify(payload)}\nSCRIPT_SUCCESS` };
          }
          if (script.includes('MCP_PONG')) return { success: true, output: 'MCP_PONG\nSCRIPT_SUCCESS' };
          if (script.includes('_p.save()')) {
            dirty = false;
            return { success: true, output: '###MF_SAVED###\nSCRIPT_SUCCESS' };
          }
          return { success: true, output: 'SCRIPT_SUCCESS: ok' };
        },
        onTerminate: () => child.kill(),
      });
      watchers.push(watcher);
      watcher.start();
      return child;
    };

    const launcher = makeLauncher(baseDir, { spawnProcess });
    await launcher.launch();
    const st = launcher.getStatus();
    expect(st.state).toBe('ready');
    expect(st.adopted).toBe(false);
    expect(st.pid).toBe(spawned!.pid);
    expect(sessionDirFromArgs.startsWith(baseDir)).toBe(true);

    const res = await launcher.executeScript('print("hi")');
    expect(res.success).toBe(true);

    // 有未保存工程：ask 拒绝并抛出 DecisionNeededError
    await expect(launcher.shutdown({ unsavedChanges: 'ask' })).rejects.toBeInstanceOf(DecisionNeededError);
    expect(launcher.getStatus().state).toBe('ready');

    // discard：发 terminate → 假进程退出 → 清理会话目录
    const out = await launcher.shutdown({ unsavedChanges: 'discard' });
    expect(out.message).toContain('已关闭');
    expect(launcher.getStatus().state).toBe('stopped');
    expect(launcher.getStatus().pid).toBeNull();
    expect(fs.existsSync(sessionDirFromArgs)).toBe(false);
  });

  it('launch()：save 选项会先保存再关闭', async () => {
    let spawned: ChildProcess | null = null;
    let saveCalled = false;
    let dirty = true;
    const spawnProcess = (_exe: string, args: string[]) => {
      const watcherPath = args.find((a) => a.startsWith('--runscript='))!.slice('--runscript='.length);
      const dir = path.dirname(watcherPath);
      const child = spawnSleeper();
      spawned = child;
      children.push(child);
      const watcher = new MockWatcher({
        dir,
        pid: child.pid as number,
        respond: (script) => {
          if (script.includes('###MF_PROJECTS###')) {
            return { success: true, output: `###MF_PROJECTS###[{"path":"C:\\\\work\\\\demo.project","dirty":${dirty}}]\nSCRIPT_SUCCESS` };
          }
          if (script.includes('_p.save()')) {
            saveCalled = true;
            dirty = false;
            return { success: true, output: '###MF_SAVED###\nSCRIPT_SUCCESS' };
          }
          return { success: true, output: 'SCRIPT_SUCCESS' };
        },
        onTerminate: () => child.kill(),
      });
      watchers.push(watcher);
      watcher.start();
      return child;
    };
    const launcher = makeLauncher(baseDir, { spawnProcess });
    await launcher.launch();
    // 接管测试：shutdown(keep-open) 不应关闭
    const keep = await launcher.shutdown({ unsavedChanges: 'keep-open' });
    expect(keep.message).toContain('保持打开');
    expect(launcher.getStatus().state).toBe('ready');

    const res = await launcher.shutdown({ unsavedChanges: 'save' });
    expect(saveCalled).toBe(true);
    expect(res.message).toContain('已关闭');
    expect(launcher.getStatus().state).toBe('stopped');
    void spawned;
  });

  it('attach 会话传 closeWindow=false 时只卸载 watcher，不杀进程', async () => {
    const child = spawnSleeper();
    children.push(child);
    const dir = path.join(baseDir, 'attach-12345-1');
    const watcher = new MockWatcher({
      dir,
      pid: child.pid as number,
      respond: (script) => {
        if (script.includes('MCP_PONG')) {
          return { success: true, output: 'MCP_PONG\nSCRIPT_SUCCESS' };
        }
        if (script.includes('###MF_PROJECTS###')) {
          return { success: true, output: '###MF_PROJECTS###[]\nSCRIPT_SUCCESS' };
        }
        return { success: true, output: 'SCRIPT_SUCCESS' };
      },
    });
    watchers.push(watcher);
    watcher.start();
    const launcher = makeLauncher(baseDir);
    expect(await launcher.adoptSessionDir(dir)).toBe(true);
    expect(launcher.getStatus().attached).toBe(true);
    const res = await launcher.shutdown({ unsavedChanges: 'discard', closeWindow: false });
    expect(res.message).toMatch(/断开/);
    expect(pidAlive(child.pid as number)).toBe(true);
    expect(launcher.getStatus().state).toBe('stopped');
    expect(fs.existsSync(dir)).toBe(false);
  });

  it('pruneSessions 清理 pid 已死亡的旧会话目录', () => {
    const deadDir = path.join(baseDir, 'dead-session');
    fs.mkdirSync(deadDir, { recursive: true });
    fs.writeFileSync(path.join(deadDir, 'ready.signal'), JSON.stringify({ pid: 999999, ipc_dir: deadDir }));
    const launcher = makeLauncher(baseDir);
    launcher.pruneSessions();
    expect(fs.existsSync(deadDir)).toBe(false);
  });
});

describe('attach 脚本生成', () => {
  it('buildAttachScript 创建 attach 会话目录，不再残留 IPC 占位符', () => {
    const script = buildAttachScript();
    expect(script).toContain('attach-');
    expect(script).toContain('metafacture-mcp');
    expect(script).toContain('terminate.signal');
    expect(script).not.toContain('{IPC_BASE_DIR}');
    expect(script).toContain('WATCHER_VERSION = "1.0.0"');
  });

  it('writeAttachScript 落盘到指定路径', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mf_attach_'));
    const target = path.join(dir, 'sub', 'attach-metafacture-mcp.py');
    const out = writeAttachScript(target);
    expect(out).toBe(target);
    expect(fs.existsSync(target)).toBe(true);
    expect(fs.readFileSync(target, 'utf-8')).toBe(buildAttachScript());
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  });
});