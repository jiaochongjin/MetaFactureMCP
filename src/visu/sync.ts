/**
 * Incremental sync manifest helpers: compile cache fingerprinting and
 * changed-page regression selection. Pure functions so they can be unit-tested
 * without MetaFacture.
 */
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';

export interface SyncPageEntry {
  hash: string;
  guid?: string;
  outputPath?: string;
  bytes?: number;
  elementCount?: number;
  imported?: boolean;
  importedAt?: string;
  verifiedHash?: string;
  verifiedAt?: string;
  lastVerifiedCase?: string;
}

export interface CompileCacheEntry {
  stateHash: string;
  applicationPath?: string;
  projectMtimeMs?: number;
  projectSize?: number;
  ok: boolean;
  errorCount: number;
  warningCount: number;
  compiledAt: string;
  elapsedMs?: number;
}

export interface ProjectSyncEntry {
  pages: Record<string, SyncPageEntry>;
  compile?: CompileCacheEntry;
  compileRuns?: number;
  compileCacheHits?: number;
}

export interface SyncManifest {
  version: number;
  projects: Record<string, ProjectSyncEntry>;
}

export interface RegressionCase {
  name: string;
  pages?: string[];
  steps: Array<Record<string, unknown>>;
}

export function normalizeProjectKey(projectPath: string): string {
  return path.resolve(projectPath).toLowerCase();
}

export function getProjectEntry(manifest: SyncManifest, projectPath: string): ProjectSyncEntry {
  if (!manifest.projects) manifest.projects = {};
  const key = normalizeProjectKey(projectPath);
  if (!manifest.projects[key]) manifest.projects[key] = { pages: {} };
  if (!manifest.projects[key].pages) manifest.projects[key].pages = {};
  return manifest.projects[key];
}

export function readSyncManifest(manifestPath: string): SyncManifest | null {
  try {
    if (!fs.existsSync(manifestPath)) return null;
    const parsed = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    if (!parsed || typeof parsed !== 'object') return null;
    if (!parsed.projects) parsed.projects = {};
    return parsed as SyncManifest;
  } catch {
    return null;
  }
}

export function getProjectFileStamp(projectAbs: string): { mtimeMs: number; size: number } | null {
  try {
    const stat = fs.statSync(projectAbs);
    return { mtimeMs: Math.trunc(stat.mtimeMs), size: stat.size };
  } catch {
    return null;
  }
}

export function computeSyncStateHash(entry: ProjectSyncEntry): string {
  const pages = Object.entries(entry.pages || {})
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([name, page]) => [name, page.hash, !!page.imported]);
  return crypto.createHash('sha256').update(JSON.stringify(pages)).digest('hex').slice(0, 24);
}

export interface CompileCacheCheck {
  hit: boolean;
  reason: string;
}

export function checkCompileCache(
  entry: ProjectSyncEntry,
  projectAbs: string,
  stateHash: string,
  applicationPath?: string
): CompileCacheCheck {
  const cache = entry.compile;
  if (!cache) return { hit: false, reason: '没有上次编译记录' };
  if (!cache.ok) return { hit: false, reason: '上次编译未成功' };
  if (cache.stateHash !== stateHash) return { hit: false, reason: '页面同步状态已变化' };
  const app = (applicationPath ?? '').trim().toLowerCase();
  if ((cache.applicationPath ?? '') !== app) return { hit: false, reason: '应用路径与上次编译不同' };
  const stamp = getProjectFileStamp(projectAbs);
  if (!stamp) return { hit: false, reason: '无法读取工程文件时间戳' };
  if (stamp.mtimeMs !== cache.projectMtimeMs || stamp.size !== cache.projectSize) {
    return { hit: false, reason: '工程文件在上次编译后已被修改' };
  }
  return { hit: true, reason: '无页面变更且工程文件未修改，复用上次编译结果' };
}

export function writeCompileCache(
  entry: ProjectSyncEntry,
  projectAbs: string,
  stateHash: string,
  applicationPath: string | undefined,
  ok: boolean,
  errorCount: number,
  warningCount: number,
  elapsedMs: number
): CompileCacheEntry {
  const stamp = getProjectFileStamp(projectAbs);
  const cache: CompileCacheEntry = {
    stateHash,
    applicationPath: (applicationPath ?? '').trim().toLowerCase(),
    projectMtimeMs: stamp?.mtimeMs,
    projectSize: stamp?.size,
    ok,
    errorCount,
    warningCount,
    compiledAt: new Date().toISOString(),
    elapsedMs,
  };
  entry.compile = cache;
  return cache;
}

/** Pages that were imported but have not passed runtime regression since their last change. */
export function listPagesNeedingVerification(entry: ProjectSyncEntry): string[] {
  return Object.entries(entry.pages || {})
    .filter(([, page]) => page.imported === true && page.verifiedHash !== page.hash)
    .map(([name]) => name)
    .sort();
}

export interface RegressionSelection {
  changedPages: string[];
  matchedCases: RegressionCase[];
  uncoveredPages: string[];
  skippedCases: string[];
}

export function selectRegressionCases(cases: RegressionCase[], entry: ProjectSyncEntry): RegressionSelection {
  const changedPages = listPagesNeedingVerification(entry);
  const changedSet = new Set(changedPages);
  const matchedCases = cases.filter((c) => (c.pages ?? []).some((p) => changedSet.has(p)));
  const covered = new Set<string>();
  for (const c of matchedCases) for (const p of c.pages ?? []) covered.add(p);
  const uncoveredPages = changedPages.filter((p) => !covered.has(p));
  const matchedNames = new Set(matchedCases.map((c) => c.name));
  const skippedCases = cases.filter((c) => !matchedNames.has(c.name)).map((c) => c.name);
  return { changedPages, matchedCases, uncoveredPages, skippedCases };
}

/** Mark page(s) verified against their current imported hash. Returns updated page names. */
export function markPagesVerified(
  entry: ProjectSyncEntry,
  pages: string[],
  caseName?: string,
  timestamp = new Date().toISOString()
): string[] {
  const updated: string[] = [];
  for (const name of pages) {
    const page = entry.pages?.[name];
    if (!page || !page.imported) continue;
    page.verifiedHash = page.hash;
    page.verifiedAt = timestamp;
    if (caseName) page.lastVerifiedCase = caseName;
    updated.push(name);
  }
  return updated;
}

export function writeSyncManifest(manifestPath: string, manifest: SyncManifest): void {
  fs.mkdirSync(path.dirname(manifestPath), { recursive: true });
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');
}