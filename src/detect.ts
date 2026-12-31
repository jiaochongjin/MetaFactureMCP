/**
 * MetaFacture 安装探测。
 *
 * MetaFacture（中科时代 SINSEGYE Automation）是基于 CODESYS V3.5 SP18 开发的 IDE，
 * 典型安装布局：
 *   <InstallDir>\CODESYS\Common\MetaFacture.exe
 *   <InstallDir>\CODESYS\Profiles\CODESYS V3.5 SP18 Patch 88.profile.xml
 *   <InstallDir>\ReleaseNotes.txt                     （首行即产品版本，如 1.2.3.1-beta）
 * 注册表卸载项：
 *   DisplayName = "MetaFacture"             InstallLocation / DisplayVersion
 *   DisplayName = "CODESYS 64 3.5.18.88"    InstallLocation（底层 CODESYS 版本）
 */

import * as fs from 'fs';
import * as path from 'path';
import { execFileSync } from 'child_process';

export interface MetaFactureInstall {
  /** 安装根目录，例如 C:\SINSEGYE Automation\MetaFacture */
  installDir: string;
  /** MetaFacture.exe 绝对路径 */
  exePath: string;
  /** 传给 --profile= 的 profile 名（文件名去掉 .profile.xml） */
  profileName: string;
  /** 安装目录下发现的所有 profile 名 */
  profiles: string[];
  /** MetaFacture 产品版本，例如 1.2.3.1-beta；未知为 'unknown' */
  version: string;
  /** 底层 CODESYS 版本，例如 3.5.18.88；未知为 'unknown' */
  codesysVersion: string;
  /** 从 profile 名解析出的 SP 号（CODESYS V3.5 SP18 ... → 18） */
  sp: number;
  /** 从 profile 名解析出的 Patch 号（Patch 88 → 88；无 Patch 为 0） */
  patch: number;
  /** 供 UI/日志展示的简短标签 */
  label: string;
}

interface RegistryMeta {
  version?: string;
  codesysVersion?: string;
}

interface RegistryEntry {
  DisplayName?: string;
  DisplayVersion?: string;
  InstallLocation?: string;
}

/** 解析 profile 名：CODESYS V3.5 SP18 Patch 88 / CODESYS V3.5 SP21 → {sp, patch}。 */
export function parseProfileName(name: string): { sp: number; patch: number } | null {
  if (!name) return null;
  const m = /^CODESYS\s+V(\d+)\.(\d+)\s+SP(\d+)(?:\s+Patch\s+(\d+))?\s*$/i.exec(name.trim());
  if (!m) return null;
  const sp = parseInt(m[3], 10);
  const patch = m[4] !== undefined ? parseInt(m[4], 10) : 0;
  if (Number.isNaN(sp) || Number.isNaN(patch)) return null;
  return { sp, patch };
}

/** 从 "CODESYS 64 3.5.18.88" 这样的显示名中提取版本号。 */
export function parseCodesysDisplayName(displayName: string): string | undefined {
  const m = /(\d+\.\d+\.\d+\.\d+)/.exec(displayName);
  return m ? m[1] : undefined;
}

function normalizeDir(p: string): string {
  return p.trim().replace(/^"+|"+$/g, '').replace(/[\\/]+$/, '');
}

function samePath(a: string, b: string): boolean {
  const norm = (s: string) => normalizeDir(s).replace(/\//g, '\\').toLowerCase();
  return norm(a) === norm(b);
}

/** 读取注册表中的 MetaFacture / CODESYS 卸载项（仅 Windows；失败返回空数组）。 */
export function readRegistryEntries(): RegistryEntry[] {
  if (process.platform !== 'win32') return [];
  const ps = [
    "$ErrorActionPreference = 'SilentlyContinue'",
    "$keys = @('HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*', 'HKLM:\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*', 'HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*')",
    "Get-ItemProperty $keys | Where-Object { $_.DisplayName -match 'MetaFacture|CODESYS' } | Select-Object DisplayName,DisplayVersion,InstallLocation | ConvertTo-Json -Compress",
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
    return (Array.isArray(parsed) ? parsed : [parsed]) as RegistryEntry[];
  } catch {
    return [];
  }
}

/** 把注册表条目转换成 installDir -> 版本信息 的映射。 */
function registryMetaMap(entries: RegistryEntry[]): Map<string, RegistryMeta> {
  const map = new Map<string, RegistryMeta>();
  const keyOf = (dir: string) => normalizeDir(dir).replace(/\//g, '\\').toLowerCase();
  for (const e of entries) {
    if (!e || !e.InstallLocation || !e.DisplayName) continue;
    const key = keyOf(e.InstallLocation);
    const cur = map.get(key) ?? {};
    if (/^MetaFacture\b/i.test(e.DisplayName.trim())) {
      if (e.DisplayVersion) cur.version = e.DisplayVersion.trim();
    } else if (/^CODESYS\b/i.test(e.DisplayName.trim())) {
      const v = parseCodesysDisplayName(e.DisplayName) || (e.DisplayVersion ? parseCodesysDisplayName(e.DisplayVersion) : undefined);
      if (v) cur.codesysVersion = v;
    }
    map.set(key, cur);
  }
  return map;
}

function readReleaseNotesVersion(installDir: string): string | undefined {
  try {
    const text = fs.readFileSync(path.join(installDir, 'ReleaseNotes.txt'), 'utf-8');
    const first = text.split(/\r?\n/).map((l) => l.trim()).find((l) => l.length > 0);
    if (first && /\d+\.\d+/.test(first)) return first;
  } catch {
    // 没有 ReleaseNotes.txt
  }
  return undefined;
}

/** 在候选安装目录中定位 MetaFacture.exe；找不到返回 null。 */
export function locateExe(candidate: string): { installDir: string; exePath: string } | null {
  const c = normalizeDir(candidate);
  if (!c) return null;
  try {
    if (fs.existsSync(c) && fs.statSync(c).isFile() && c.toLowerCase().endsWith('metafacture.exe')) {
      const exePath = c;
      const dir = path.dirname(exePath);
      let installDir = dir;
      if (path.basename(dir).toLowerCase() === 'common') {
        const parent = path.dirname(dir);
        installDir = path.basename(parent).toLowerCase() === 'codesys' ? path.dirname(parent) : parent;
      }
      return { installDir, exePath };
    }
    const direct = [
      path.join(c, 'CODESYS', 'Common', 'MetaFacture.exe'),
      path.join(c, 'Common', 'MetaFacture.exe'),
      path.join(c, 'MetaFacture.exe'),
    ];
    for (const p of direct) {
      if (fs.existsSync(p)) {
        return {
          installDir: p.toLowerCase() === path.join(c, 'MetaFacture.exe').toLowerCase() ? c : c,
          exePath: p,
        };
      }
    }
    // 父目录（例如 C:\SINSEGYE Automation）：向下找一层 <sub>\CODESYS\Common\MetaFacture.exe
    for (const entry of fs.readdirSync(c, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const sub = path.join(c, entry.name);
      const p = path.join(sub, 'CODESYS', 'Common', 'MetaFacture.exe');
      if (fs.existsSync(p)) return { installDir: sub, exePath: p };
    }
  } catch {
    // 路径不存在或无权限
  }
  return null;
}

/** 列出安装目录下的 profile，按 SP、Patch 从高到低排序。 */
export function listProfiles(installDir: string, exePath?: string): string[] {
  const candidates: string[] = [];
  if (exePath) candidates.push(path.join(path.dirname(path.dirname(exePath)), 'Profiles'));
  candidates.push(path.join(installDir, 'CODESYS', 'Profiles'));
  candidates.push(path.join(installDir, 'Profiles'));
  for (const dir of candidates) {
    try {
      const names = fs
        .readdirSync(dir)
        .filter((f) => f.toLowerCase().endsWith('.profile.xml'))
        .map((f) => f.slice(0, -'.profile.xml'.length));
      if (names.length > 0) {
        return names.sort((a, b) => {
          const pa = parseProfileName(a) ?? { sp: -1, patch: -1 };
          const pb = parseProfileName(b) ?? { sp: -1, patch: -1 };
          return pb.sp - pa.sp || pb.patch - pa.patch;
        });
      }
    } catch {
      // 换下一个候选目录
    }
  }
  return [];
}

export function buildInstall(
  installDir: string,
  exePath: string,
  meta: RegistryMeta
): MetaFactureInstall {
  const profiles = listProfiles(installDir, exePath);
  const profileName = profiles[0] ?? '';
  const parsed = parseProfileName(profileName) ?? { sp: 0, patch: 0 };
  const version = meta.version || readReleaseNotesVersion(installDir) || 'unknown';
  const codesysVersion = meta.codesysVersion || 'unknown';
  const label = `MetaFacture ${version} (CODESYS ${codesysVersion})`;
  return {
    installDir: normalizeDir(installDir),
    exePath,
    profileName,
    profiles,
    version,
    codesysVersion,
    sp: parsed.sp,
    patch: parsed.patch,
    label,
  };
}

export interface DetectOptions {
  /** 注入用：替换注册表读取（测试）。 */
  readRegistry?: () => RegistryEntry[];
  /** 注入用：环境变量（默认 process.env）。 */
  env?: NodeJS.ProcessEnv;
  /** 注入用：额外的候选目录/可执行文件位置。 */
  extraCandidates?: string[];
  /** 是否包含默认目录（C:\SINSEGYE Automation\MetaFacture、Program Files 等），默认 true。 */
  includeDefaultDirs?: boolean;
}

/**
 * 探测本机 MetaFacture 安装。
 * 优先级：显式 extraCandidates / METAFACTURE_PATH → 注册表安装位置 → 常见默认目录。
 * 结果去重（按 exe 路径），版本高的排前面。
 */
export function detectInstalls(opts: DetectOptions = {}): MetaFactureInstall[] {
  const env = opts.env ?? process.env;
  const entries = (opts.readRegistry ?? readRegistryEntries)();
  const metaMap = registryMetaMap(entries);

  const candidates: string[] = [];
  // 1) 显式（--metafacture-path 等）
  for (const c of opts.extraCandidates ?? []) candidates.push(c);
  // 2) 环境变量
  if (env.METAFACTURE_PATH) candidates.push(env.METAFACTURE_PATH);
  // 3) 注册表里的 MetaFacture 安装位置
  for (const e of entries) {
    if (e && e.InstallLocation && e.DisplayName && /^MetaFacture\b/i.test(e.DisplayName.trim())) {
      candidates.push(e.InstallLocation);
    }
  }
  // 4) 默认目录（中科时代默认安装路径 + Program Files 下的 MetaFacture*）
  if (opts.includeDefaultDirs !== false) {
    candidates.push('C:\\SINSEGYE Automation\\MetaFacture');
    if (env['ProgramFiles']) {
      candidates.push(path.join(env['ProgramFiles'], 'MetaFacture'));
      candidates.push(env['ProgramFiles']);
    }
    if (env['ProgramFiles(x86)']) {
      candidates.push(env['ProgramFiles(x86)']);
    }
    candidates.push('C:\\Program Files');
    candidates.push('C:\\Program Files (x86)');
  }

  const found: MetaFactureInstall[] = [];
  const seen = new Set<string>();
  const tryAdd = (loc: { installDir: string; exePath: string } | null) => {
    if (!loc) return;
    const key = loc.exePath.replace(/\//g, '\\').toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    let meta: RegistryMeta = {};
    for (const [dirKey, m] of metaMap) {
      if (samePath(dirKey, loc.installDir)) {
        meta = m;
        break;
      }
    }
    found.push(buildInstall(loc.installDir, loc.exePath, meta));
  };

  for (const c of candidates) {
    tryAdd(locateExe(c));
  }

  return found.sort((a, b) => {
    if (a.sp !== b.sp) return b.sp - a.sp;
    if (a.patch !== b.patch) return b.patch - a.patch;
    return a.version.localeCompare(b.version);
  });
}

/** 生成可直接粘贴到 MCP 客户端配置里的 JSON 片段。 */
export function buildMcpConfig(
  install: MetaFactureInstall,
  binPath: string,
  opts: { workspace?: string; name?: string; command?: string } = {}
): Record<string, unknown> {
  const args = [binPath, '--metafacture-path', install.exePath];
  if (install.profileName) args.push('--metafacture-profile', install.profileName);
  if (opts.workspace) args.push('--workspace', opts.workspace);
  return {
    mcpServers: {
      [opts.name || 'metafacture']: {
        command: opts.command || 'node',
        args,
        env: {},
      },
    },
  };
}