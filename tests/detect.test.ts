import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  parseProfileName,
  parseCodesysDisplayName,
  locateExe,
  listProfiles,
  detectInstalls,
  buildMcpConfig,
} from '../src/detect';

describe('detect: 解析函数', () => {
  it('parseProfileName 解析 MetaFacture/CODESYS 的 profile 名', () => {
    expect(parseProfileName('CODESYS V3.5 SP18 Patch 88')).toEqual({ sp: 18, patch: 88 });
    expect(parseProfileName('CODESYS V3.5 SP21')).toEqual({ sp: 21, patch: 0 });
    expect(parseProfileName('CODESYS V3.5 SP16 Patch 4')).toEqual({ sp: 16, patch: 4 });
    expect(parseProfileName('MetaFacture V1.2')).toBeNull();
    expect(parseProfileName('')).toBeNull();
  });

  it('parseCodesysDisplayName 从卸载项显示名提取版本号', () => {
    expect(parseCodesysDisplayName('CODESYS 64 3.5.18.88')).toBe('3.5.18.88');
    expect(parseCodesysDisplayName('CODESYS 3.5.21.50')).toBe('3.5.21.50');
    expect(parseCodesysDisplayName('MetaFacture')).toBeUndefined();
  });
});

describe('detect: 模拟安装目录', () => {
  let root: string;
  let installDir: string;
  let exePath: string;

  beforeAll(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'mf_detect_'));
    installDir = path.join(root, 'MetaFactureTest');
    exePath = path.join(installDir, 'CODESYS', 'Common', 'MetaFacture.exe');
    fs.mkdirSync(path.dirname(exePath), { recursive: true });
    fs.writeFileSync(exePath, 'MZ-fake');
    const profilesDir = path.join(installDir, 'CODESYS', 'Profiles');
    fs.mkdirSync(profilesDir, { recursive: true });
    fs.writeFileSync(path.join(profilesDir, 'CODESYS V3.5 SP18 Patch 4.profile.xml'), '<Profile/>');
    fs.writeFileSync(path.join(profilesDir, 'CODESYS V3.5 SP18 Patch 88.profile.xml'), '<Profile/>');
    fs.writeFileSync(path.join(profilesDir, 'Informational.txt'), 'ignore me');
    fs.writeFileSync(path.join(installDir, 'ReleaseNotes.txt'), '1.2.3.1-beta\n其他说明\n');
  });

  afterAll(() => {
    try {
      fs.rmSync(root, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  });

  it('locateExe 支持父目录、安装目录和 exe 路径三种传法', () => {
    expect(locateExe(root)?.installDir).toBe(installDir);
    expect(locateExe(installDir)?.exePath).toBe(exePath);
    const byExe = locateExe(exePath);
    expect(byExe?.exePath).toBe(exePath);
    expect(byExe?.installDir).toBe(installDir);
    expect(locateExe(path.join(root, 'nope'))).toBeNull();
  });

  it('listProfiles 只取 .profile.xml 并按 SP、Patch 从高到低排序', () => {
    const profiles = listProfiles(installDir, exePath);
    expect(profiles).toEqual(['CODESYS V3.5 SP18 Patch 88', 'CODESYS V3.5 SP18 Patch 4']);
  });

  it('detectInstalls 合并注册表信息（MetaFacture 版本 + CODESYS 版本）', () => {
    const registry = [
      { DisplayName: 'MetaFacture', DisplayVersion: '9.9.9-test', InstallLocation: installDir + '\\' },
      { DisplayName: 'CODESYS 64 3.5.18.88', DisplayVersion: null as unknown as string, InstallLocation: installDir },
    ];
    const found = detectInstalls({
      extraCandidates: [root],
      readRegistry: () => registry,
      env: {},
      includeDefaultDirs: false,
    });
    expect(found).toHaveLength(1);
    const inst = found[0];
    expect(inst.installDir).toBe(installDir);
    expect(inst.exePath).toBe(exePath);
    expect(inst.profileName).toBe('CODESYS V3.5 SP18 Patch 88');
    expect(inst.version).toBe('9.9.9-test');
    expect(inst.codesysVersion).toBe('3.5.18.88');
    expect(inst.sp).toBe(18);
    expect(inst.patch).toBe(88);
    expect(inst.label).toContain('MetaFacture 9.9.9-test');
  });

  it('detectInstalls 没有注册表信息时从 ReleaseNotes 读取版本', () => {
    const found = detectInstalls({
      extraCandidates: [exePath],
      readRegistry: () => [],
      env: {},
      includeDefaultDirs: false,
    });
    expect(found).toHaveLength(1);
    expect(found[0].version).toBe('1.2.3.1-beta');
    expect(found[0].codesysVersion).toBe('unknown');
  });

  it('buildMcpConfig 生成可直接粘贴的 MCP 配置', () => {
    const inst = detectInstalls({
      extraCandidates: [root],
      readRegistry: () => [],
      env: {},
      includeDefaultDirs: false,
    })[0];
    const cfg = buildMcpConfig(inst, 'C:\\tools\\metafacture-mcp\\dist\\bin.js', { workspace: 'C:\\work' }) as any;
    expect(cfg.mcpServers.metafacture.command).toBe('node');
    expect(cfg.mcpServers.metafacture.args).toContain('--metafacture-path');
    expect(cfg.mcpServers.metafacture.args).toContain(exePath);
    expect(cfg.mcpServers.metafacture.args).toContain('--metafacture-profile');
    expect(cfg.mcpServers.metafacture.args).toContain('CODESYS V3.5 SP18 Patch 88');
    expect(cfg.mcpServers.metafacture.args).toContain('--workspace');
  });
});