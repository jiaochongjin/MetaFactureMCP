import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  installAttachCommand,
  getAttachCommandStatus,
  buildAttachLauncher,
  attachButtonIcon,
  ATTACH_BUTTON_NAME,
  ATTACH_ICON,
  ATTACH_LAUNCHER,
} from '../src/attach-command';

describe('MetaFacture Script Commands 一键接管按钮', () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mf_attach_cmd_'));
  });

  afterEach(() => {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  });

  it('安装 config.json / ico / launcher，并保留其他已有命令', () => {
    const configPath = path.join(dir, 'config.json');
    fs.writeFileSync(
      configPath,
      JSON.stringify([{ Name: 'Other', Desc: 'x', Icon: 'other.ico', Path: 'other.py' }]),
      'utf-8'
    );
    const scriptPath = path.join(dir, 'attach-metafacture-mcp.py');
    const res = installAttachCommand(scriptPath, dir);
    expect(res.changed).toBe(true);
    expect(res.commands).toBe(2);
    expect(res.configPath).toBe(configPath);
    expect(fs.existsSync(res.iconPath)).toBe(true);
    expect(fs.existsSync(res.launcherPath)).toBe(true);
    expect(fs.readFileSync(res.launcherPath, 'utf-8')).toContain(scriptPath);
    expect(fs.readFileSync(res.launcherPath, 'utf-8')).toContain('exec(compile(');
    expect(attachButtonIcon().length).toBeGreaterThan(100);

    const parsed = JSON.parse(fs.readFileSync(configPath, 'utf-8'));
    expect(parsed).toHaveLength(2);
    expect(parsed[0].Name).toBe('Other');
    expect(parsed[1]).toMatchObject({
      Name: ATTACH_BUTTON_NAME,
      Icon: ATTACH_ICON,
      Path: ATTACH_LAUNCHER,
    });
    expect(getAttachCommandStatus(dir)).toMatchObject({ installed: true, commands: 2 });
  });

  it('重复安装幂等：不重复追加命令，第二次 changed=false', () => {
    const scriptPath = path.join(dir, 'attach.py');
    installAttachCommand(scriptPath, dir);
    const second = installAttachCommand(scriptPath, dir);
    expect(second.changed).toBe(false);
    expect(second.commands).toBe(1);
    const parsed = JSON.parse(fs.readFileSync(second.configPath, 'utf-8'));
    expect(parsed.filter((c: any) => c.Name === ATTACH_BUTTON_NAME)).toHaveLength(1);
  });

  it('旧 config.json 不是合法 JSON 时拒绝写入且不改动原文件', () => {
    const configPath = path.join(dir, 'config.json');
    fs.writeFileSync(configPath, '{ not json', 'utf-8');
    expect(() => installAttachCommand(path.join(dir, 'a.py'), dir)).toThrow(/不是合法 JSON/);
    expect(fs.readFileSync(configPath, 'utf-8')).toBe('{ not json');
    expect(fs.existsSync(path.join(dir, ATTACH_LAUNCHER))).toBe(false);
    expect(fs.existsSync(path.join(dir, ATTACH_ICON))).toBe(false);
  });

  it('命令数已达 16 条时拒绝追加', () => {
    const configPath = path.join(dir, 'config.json');
    const list = Array.from({ length: 16 }, (_, i) => ({
      Name: `Cmd${i}`,
      Icon: 'x.ico',
      Path: 'x.py',
    }));
    fs.writeFileSync(configPath, JSON.stringify(list), 'utf-8');
    expect(() => installAttachCommand(path.join(dir, 'a.py'), dir)).toThrow(/最多读取 16 条/);
    expect(JSON.parse(fs.readFileSync(configPath, 'utf-8'))).toHaveLength(16);
  });

  it('launcher 使用相对路径的配套脚本并执行绝对路径的 attach 脚本', () => {
    const code = buildAttachLauncher('C:\\Temp\\attach.py');
    expect(code).toContain('_p = r"C:\\Temp\\attach.py"');
    expect(code).toContain('exec(compile(_src, _p, "exec"), {"__name__": "__main__"})');
  });
});