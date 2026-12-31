/**
 * @codesys/mcp-toolkit 对齐增强工具：
 * search_code / get_outline / get_signature / checkpoint / get_changes / revert_object /
 * export_sources / project_report / get_devices / get_io_list / sim_test / wait。
 * 全部基于现有 ScriptEngine 脚本与文件快照实现，不依赖未公开 IDE 内部服务。
 */
import * as fs from 'fs';
import * as path from 'path';
import * as crypto from 'crypto';
import { z } from 'zod';
import { IpcResult } from './types';
import { ScriptManager, pyLiteral, pyRaw, pyTriple } from './script-manager';

type ToolResponse = { content: Array<{ type: 'text'; text: string }>; isError: boolean };

export interface ExtraToolContext {
  addTool: (
    name: string,
    description: string,
    shape: Record<string, z.ZodTypeAny>,
    handler: (args: any) => Promise<ToolResponse>
  ) => void;
  scriptManager: ScriptManager;
  executor: { executeScript(content: string, timeoutMs?: number): Promise<IpcResult> };
  workspaceDir: string;
  runProjectScript: (
    scriptName: string,
    args: { projectFilePath: string; applicationPath?: string },
    extraParams: Record<string, string>,
    helpers: string[],
    timeoutMs?: number
  ) => Promise<IpcResult>;
}

interface TextObject {
  path: string;
  type: string;
  declaration?: string;
  implementation?: string;
}

const textResponse = (text: string, isError = false): ToolResponse => ({
  content: [{ type: 'text' as const, text }],
  isError,
});

const stripDebug = (output: string): string =>
  output
    .split(/\r?\n/)
    .filter((l) => !/^\s*DEBUG:/.test(l))
    .join('\n')
    .trim();

function between(output: string, start: string, end: string): string | null {
  const s = output.indexOf(start);
  const e = output.indexOf(end);
  if (s === -1 || e === -1 || e <= s) return null;
  return output.substring(s + start.length, e).trim();
}

function pLit(v: string): string {
  return pyLiteral(v);
}

function pyStrList(items: string[]): string {
  return '[' + items.map(pyLiteral).join(', ') + ']';
}

function pyAssignments(items: Array<{ expression: string; value: string }>): string {
  return '[' + items.map((a) => `(${pyLiteral(a.expression)}, ${pyLiteral(a.value)})`).join(', ') + ']';
}

function projectKey(projectFilePath: string): string {
  const base = path.basename(projectFilePath).replace(/[^A-Za-z0-9_.-]+/g, '_');
  const hash = crypto.createHash('sha1').update(path.resolve(projectFilePath).toLowerCase()).digest('hex').slice(0, 8);
  return `${base}-${hash}`;
}

function normalizePath(p: string): string {
  return p.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
}

/** 脚本返回 Device/Plc Logic/Application/...，set_pou_code 需要 Application/... */
function toPouPath(p: string): string {
  const n = normalizePath(p);
  const idx = n.toLowerCase().indexOf('/application/');
  if (idx >= 0) return n.substring(idx + 1);
  if (n.toLowerCase().startsWith('application/')) return n;
  return n;
}

async function readAllObjects(ctx: ExtraToolContext, projectFilePath: string): Promise<TextObject[]> {
  const res = await ctx.runProjectScript('get_all_pou_code', { projectFilePath }, {}, ['ensure_project_open'], 180000);
  if (!(res.success && res.output.includes('SCRIPT_SUCCESS'))) {
    throw new Error(`读取工程代码失败: ${stripDebug(res.output || res.error || '')}`);
  }
  const body = between(res.output, '### ALL_POU_CODE_START ###', '### ALL_POU_CODE_END ###');
  if (!body) throw new Error('get_all_pou_code 输出缺少 ALL_POU_CODE 标记。');
  return JSON.parse(body) as TextObject[];
}

function declareKind(obj: TextObject): string {
  const decl = (obj.declaration || '').trim();
  const code = decl.replace(/\(\*[\s\S]*?\*\)|\/\/[^\n]*/g, ' ').trim();
  if (/^FUNCTION_BLOCK\b/i.test(code)) return 'FUNCTION_BLOCK';
  if (/^PROGRAM\b/i.test(code)) return 'PROGRAM';
  if (/^FUNCTION\b/i.test(code)) return 'FUNCTION';
  if (/^TYPE\b[\s\S]*\bSTRUCT\b/i.test(code)) return 'STRUCT';
  if (/^TYPE\b[\s\S]*\bUNION\b/i.test(code)) return 'UNION';
  if (/^TYPE\b[\s\S]*\bEND_TYPE\b/i.test(code) && /^TYPE\s+\w+\s*:\s*\(/i.test(code)) return 'ENUM';
  if (/^TYPE\b/i.test(code)) return 'ALIAS/DUT';
  if (/^VAR_GLOBAL\b/i.test(code)) return 'GVL';
  if (/^METHOD\b/i.test(code)) return 'METHOD';
  if (/^PROPERTY\b/i.test(code)) return 'PROPERTY';
  if (/^ACTION\b/i.test(code)) return 'ACTION';
  if (/^INTERFACE\b/i.test(code)) return 'INTERFACE';
  return 'OBJECT';
}

function extractVariables(decl: string): string[] {
  const lines = decl.split(/\r?\n/);
  const out: string[] = [];
  let inVar = false;
  for (const line of lines) {
    const clean = line.replace(/\/\/.*$/, '').trim();
    if (/^(VAR_INPUT|VAR_OUTPUT|VAR_IN_OUT|VAR|VAR_PUBLIC|VAR_PROTECTED|VAR_PRIVATE|VAR_GLOBAL)\b/i.test(clean)) {
      inVar = true;
      out.push(clean.replace(/\s+/g, ' '));
      continue;
    }
    if (/^END_VAR\b/i.test(clean)) {
      inVar = false;
      continue;
    }
    if (inVar) {
      if (!clean) continue;
      if (/^(VAR|END_|METHOD|FUNCTION|PROPERTY|ACTION|TYPE|STRUCT|UNION)\b/i.test(clean)) {
        inVar = false;
        continue;
      }
      if (clean.includes(':')) out.push('  ' + clean);
    }
  }
  return out;
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function lineDiff(oldText: string, newText: string, maxLines = 80): string[] {
  const a = (oldText || '').split(/\r?\n/);
  const b = (newText || '').split(/\r?\n/);
  if (a.length > 350 || b.length > 350) {
    let prefix = 0;
    while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) prefix++;
    let suffix = 0;
    while (suffix < a.length - prefix && suffix < b.length - prefix && a[a.length - 1 - suffix] === b[b.length - 1 - suffix]) suffix++;
    return [`  [大对象差异摘要] 旧 ${a.length} 行 -> 新 ${b.length} 行，差异起始旧第 ${prefix + 1} 行 / 新第 ${prefix + 1} 行`];
  }
  const dp: number[][] = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const out: string[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      out.push(`- ${a[i]}`);
      i++;
    } else {
      out.push(`+ ${b[j]}`);
      j++;
    }
    if (out.length >= maxLines) {
      out.push('  ...（省略更多差异）');
      break;
    }
  }
  while (i < a.length && out.length < maxLines) out.push(`- ${a[i++]}`);
  while (j < b.length && out.length < maxLines) out.push(`+ ${b[j++]}`);
  return out;
}

function checkpointDir(ctx: ExtraToolContext, projectFilePath: string): string {
  return path.join(ctx.workspaceDir, '.metafacture-checkpoints', projectKey(projectFilePath));
}

function listCheckpointFiles(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .map((f) => path.join(dir, f));
}

function loadCheckpoint(ctx: ExtraToolContext, projectFilePath: string, name?: string): { file: string; data: any } {
  const dir = checkpointDir(ctx, projectFilePath);
  if (name) {
    const file = path.join(dir, `${name.replace(/[^A-Za-z0-9_.-]+/g, '_')}.json`);
    if (!fs.existsSync(file)) throw new Error(`检查点不存在: ${name}。可用检查点: ${listCheckpointFiles(dir).map((f) => path.basename(f, '.json')).join(', ') || '(无)'}`);
    return { file, data: JSON.parse(fs.readFileSync(file, 'utf8')) };
  }
  const files = listCheckpointFiles(dir).sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
  if (files.length === 0) throw new Error('没有检查点，请先调用 checkpoint 创建快照。');
  return { file: files[0], data: JSON.parse(fs.readFileSync(files[0], 'utf8')) };
}

function valueFromReadOutput(output: string, expression: string): string | null {
  const body = between(output, '### VALUES_START ###', '### VALUES_END ###');
  if (!body) return null;
  for (const line of body.split(/\r?\n/)) {
    const idx = line.indexOf(' = ');
    if (idx < 0) continue;
    if (line.substring(0, idx).trim() === expression) return line.substring(idx + 3).trim();
  }
  return null;
}

function stripIecPrefix(v: string): string {
  return v.trim().replace(/^(?:BOOL|BYTE|WORD|DWORD|LWORD|SINT|INT|DINT|LINT|USINT|UINT|UDINT|ULINT|REAL|LREAL|STRING|WSTRING)#/i, '').replace(/^"(.*)"$/s, '$1');
}

function valuesEqual(actual: string, expected: string, tolerance?: number): boolean {
  const a = stripIecPrefix(actual);
  const e = stripIecPrefix(expected);
  const an = Number(a);
  const en = Number(e);
  if (!Number.isNaN(an) && !Number.isNaN(en)) {
    if (tolerance !== undefined) return Math.abs(an - en) <= tolerance;
    return Math.abs(an - en) < 1e-9;
  }
  return a.trim().toUpperCase() === e.trim().toUpperCase();
}

export function registerToolkitExtraTools(ctx: ExtraToolContext): void {
  const { addTool, workspaceDir, runProjectScript } = ctx;
  const onlineHelpers = ['ensure_project_open', 'select_application', 'find_object_by_path', 'ensure_online_connection'];

  addTool(
    'search_code',
    '在所有文本对象（POU / DUT / GVL / Method / Property / Action）的声明与实现中做全文或正则搜索，返回 对象路径:行号 [decl|impl]: 匹配行。对应 @codesys/mcp-toolkit 的 search_code。',
    {
      projectFilePath: z.string().describe('工程文件路径。'),
      query: z.string().min(1).describe('要搜索的文本或正则表达式。'),
      regex: z.boolean().optional().describe('是否按正则表达式匹配，默认 false（纯文本）。'),
      caseSensitive: z.boolean().optional().describe('是否区分大小写，默认 false。'),
      maxResults: z.number().int().min(1).max(1000).optional().describe('最多返回的匹配条数，默认 100。'),
    },
    async (args: { projectFilePath: string; query: string; regex?: boolean; caseSensitive?: boolean; maxResults?: number }) => {
      const objects = await readAllObjects(ctx, args.projectFilePath);
      const pattern = args.regex ? args.query : escapeRegExp(args.query);
      const re = new RegExp(pattern, args.caseSensitive ? 'g' : 'gi');
      const maxResults = args.maxResults ?? 100;
      const hits: string[] = [];
      let total = 0;
      for (const obj of objects) {
        for (const [field, text] of [['decl', obj.declaration], ['impl', obj.implementation]] as Array<[string, string | undefined]>) {
          if (!text) continue;
          const lines = text.split(/\r?\n/);
          for (let i = 0; i < lines.length; i++) {
            re.lastIndex = 0;
            if (!re.test(lines[i])) continue;
            total++;
            if (hits.length < maxResults) {
              const snippet = lines[i].length > 260 ? lines[i].slice(0, 257) + '...' : lines[i];
              hits.push(`${obj.path}:${i + 1} [${field}]: ${snippet.trim()}`);
            }
          }
        }
      }
      const header = `搜索 "${args.query}"：共 ${total} 处匹配，显示 ${hits.length} 条\n`;
      return textResponse(header + (hits.join('\n') || '（无匹配）'));
    }
  );

  const buildOutline = async (projectFilePath: string, filterPath?: string): Promise<string> => {
    const objects = await readAllObjects(ctx, projectFilePath);
    const fileterNorm = filterPath ? normalizePath(filterPath).toLowerCase() : '';
    const rows = objects.filter((o) => !fileterNorm || normalizePath(o.path).toLowerCase().endsWith(fileterNorm) || normalizePath(o.path).toLowerCase().includes('/' + fileterNorm + '/') || normalizePath(o.path).toLowerCase().includes('/' + fileterNorm));
    const lines: string[] = [];
    const buckets = new Map<string, TextObject[]>();
    for (const o of rows) {
      const p = normalizePath(o.path);
      const slash = p.lastIndexOf('/');
      const folder = slash >= 0 ? p.slice(0, slash) : '(root)';
      if (!buckets.has(folder)) buckets.set(folder, []);
      buckets.get(folder)!.push(o);
    }
    for (const [folder, list] of buckets) {
      lines.push(`## ${folder}`);
      for (const o of list) {
        const kind = declareKind(o);
        const name = normalizePath(o.path).split('/').pop() || o.path;
        const isChild = list.some((p) => normalizePath(p.path) !== normalizePath(o.path) && normalizePath(o.path).startsWith(normalizePath(p.path) + '/'));
        if (isChild) continue;
        lines.push(`- ${name} [${kind}]`);
        if (o.declaration) {
          const header = o.declaration.split(/\r?\n/).map((s) => s.trim()).find((s) => /^(FUNCTION_BLOCK|PROGRAM|FUNCTION|TYPE|INTERFACE|VAR_GLOBAL|METHOD|PROPERTY|ACTION|PROPERTY)/i.test(s));
          if (header) lines.push(`  ${header}`);
          const vars = extractVariables(o.declaration);
          for (const v of vars) lines.push(`  ${v}`);
        }
        // 方法 / 属性 / 动作作为子对象
        const children = objects.filter((c) => normalizePath(c.path).toLowerCase().startsWith(normalizePath(o.path).toLowerCase() + '/'));
        for (const c of children) {
          const cname = normalizePath(c.path).split('/').pop() || '';
          const ckind = declareKind(c);
          lines.push(`    · ${cname} [${ckind}]`);
        }
      }
      lines.push('');
    }
    if (lines.length === 0) return '未找到匹配的对象。';
    const summary = objects.reduce<Record<string, number>>((acc, o) => {
      const k = declareKind(o);
      acc[k] = (acc[k] || 0) + 1;
      return acc;
    }, {});
    return `# 工程大纲（${rows.length}/${objects.length} 个文本对象）\n统计: ${Object.entries(summary).map(([k, v]) => `${k}=${v}`).join(', ')}\n\n` + lines.join('\n');
  };

  addTool(
    'get_outline',
    '工程大纲：按文件夹列出 POU / DUT / GVL / 接口及其声明头、接口变量、方法和属性，不必逐个读取完整实现。可选 path 过滤某个对象或文件夹。对应 @codesys/mcp-toolkit 的 get_outline。',
    {
      projectFilePath: z.string().describe('工程文件路径。'),
      path: z.string().optional().describe('可选：只查看某个对象/文件夹（例如 Application/PackML/01_Components）。'),
    },
    async (args: { projectFilePath: string; path?: string }) => {
      const text = await buildOutline(args.projectFilePath, args.path);
      return textResponse(text);
    }
  );

  addTool(
    'get_signature',
    '读取某对象（FB/Program/Function/DUT/GVL/Interface）的接口签名：声明原文 + 变量/方法/属性/动作概要；可选过滤声明文本。对应 @codesys/mcp-toolkit 的 get_signature（基于源码大纲实现）。',
    {
      projectFilePath: z.string().describe('工程文件路径。'),
      objectPath: z.string().describe('对象路径（支持 Application/FB 或名称尾部片段）。'),
    },
    async (args: { projectFilePath: string; objectPath: string }) => {
      const objects = await readAllObjects(ctx, args.projectFilePath);
      const target = normalizePath(args.objectPath).toLowerCase();
      const match = objects.find((o) => normalizePath(o.path).toLowerCase().endsWith(target) || normalizePath(o.path).toLowerCase().endsWith('/' + target));
      if (!match) return textResponse(`未找到对象: ${args.objectPath}`, true);
      const children = objects.filter((c) => normalizePath(c.path).toLowerCase().startsWith(normalizePath(match.path).toLowerCase() + '/'));
      const lines: string[] = [];
      lines.push(`# ${match.path} [${declareKind(match)}]`);
      lines.push('## 声明');
      lines.push(match.declaration || '(无声明)');
      const vars = extractVariables(match.declaration || '');
      if (vars.length) {
        lines.push('## 变量概要');
        lines.push(vars.join('\n'));
      }
      if (children.length) {
        lines.push('## 方法 / 属性 / 动作');
        for (const c of children) lines.push(`- ${normalizePath(c.path).split('/').pop()} [${declareKind(c)}]${c.declaration ? ' : ' + c.declaration.replace(/\s+/g, ' ').slice(0, 140) : ''}`);
      }
      return textResponse(lines.join('\n'));
    }
  );

  addTool(
    'checkpoint',
    '为工程全部文本对象创建检查点快照（保存到 workspace/.metafacture-checkpoints），供 get_changes / revert_object 对比与回滚。对应 @codesys/mcp-toolkit 的 checkpoint。',
    {
      projectFilePath: z.string().describe('工程文件路径。'),
      name: z.string().optional().describe('检查点名称，默认 snapshot-<时间戳>。'),
      description: z.string().optional().describe('可选说明。'),
    },
    async (args: { projectFilePath: string; name?: string; description?: string }) => {
      const objects = await readAllObjects(ctx, args.projectFilePath);
      const dir = checkpointDir(ctx, args.projectFilePath);
      fs.mkdirSync(dir, { recursive: true });
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      const rawName = args.name || `snapshot-${stamp}`;
      const safeName = rawName.replace(/[^A-Za-z0-9_.\u4e00-\u9fa5-]+/g, '_');
      const file = path.join(dir, `${safeName}.json`);
      const map: Record<string, TextObject> = {};
      for (const o of objects) {
        const key = normalizePath(o.path);
        map[key] = { path: o.path, type: o.type, declaration: o.declaration ?? '', implementation: o.implementation ?? '' };
      }
      const data = {
        name: safeName,
        project: path.resolve(args.projectFilePath),
        createdAt: new Date().toISOString(),
        description: args.description || '',
        objects: map,
      };
      fs.writeFileSync(file, JSON.stringify(data, null, 2), 'utf8');
      return textResponse(`检查点已创建: ${safeName}\n工程: ${args.projectFilePath}\n对象数: ${objects.length}\n文件: ${file}`);
    }
  );

  addTool(
    'get_changes',
    '对比当前工程与检查点（默认最新检查点），列出新增/删除/修改的文本对象及行级差异。对应 @codesys/mcp-toolkit 的 get_changes。',
    {
      projectFilePath: z.string().describe('工程文件路径。'),
      checkpoint: z.string().optional().describe('检查点名称，省略 = 最新。'),
      objectPath: z.string().optional().describe('可选：只看某个对象/路径片段。'),
      maxDiffLines: z.number().int().min(5).max(400).optional().describe('每个对象最多显示的行差异数，默认 80。'),
    },
    async (args: { projectFilePath: string; checkpoint?: string; objectPath?: string; maxDiffLines?: number }) => {
      const cp = loadCheckpoint(ctx, args.projectFilePath, args.checkpoint);
      const current = await readAllObjects(ctx, args.projectFilePath);
      const oldMap: Record<string, TextObject> = cp.data.objects || {};
      const newMap: Record<string, TextObject> = {};
      for (const o of current) newMap[normalizePath(o.path)] = o;
      const filter = args.objectPath ? normalizePath(args.objectPath).toLowerCase() : '';
      const keys = Array.from(new Set([...Object.keys(oldMap), ...Object.keys(newMap)])).sort();
      const out: string[] = [`检查点: ${path.basename(cp.file, '.json')} (${cp.data.createdAt || '?'})`];
      let changed = 0;
      let added = 0;
      let removed = 0;
      for (const key of keys) {
        if (filter && !key.toLowerCase().includes(filter)) continue;
        const o = oldMap[key];
        const n = newMap[key];
        if (!o && n) {
          added++;
          out.push(`\n### 新增对象: ${toPouPath(key)} [${declareKind(n)}]`);
          if (n.declaration) out.push('  + ' + n.declaration.replace(/\r?\n/g, '\n  + ').slice(0, 4000));
          if (n.implementation) out.push('  + ' + n.implementation.replace(/\r?\n/g, '\n  + ').slice(0, 4000));
          continue;
        }
        if (o && !n) {
          removed++;
          out.push(`\n### 已删除对象: ${toPouPath(key)}`);
          continue;
        }
        if (!o || !n) continue;
        const dDiff = (o.declaration || '') !== (n.declaration || '') ? lineDiff(o.declaration || '', n.declaration || '', args.maxDiffLines ?? 80) : [];
        const iDiff = (o.implementation || '') !== (n.implementation || '') ? lineDiff(o.implementation || '', n.implementation || '', args.maxDiffLines ?? 80) : [];
        if (dDiff.length === 0 && iDiff.length === 0) continue;
        changed++;
        out.push(`\n### 修改对象: ${toPouPath(key)}`);
        if (dDiff.length) {
          out.push('  [声明]');
          for (const l of dDiff) out.push('  ' + l);
        }
        if (iDiff.length) {
          out.push('  [实现]');
          for (const l of iDiff) out.push('  ' + l);
        }
      }
      out.unshift(`共 ${changed} 个修改，${added} 个新增，${removed} 个删除。\n`);
      return textResponse(out.join('\n'));
    }
  );

  addTool(
    'revert_object',
    '将某个文本对象回滚到检查点中的声明与实现（基于 set_pou_code）；支持对象路径尾部匹配。对应 @codesys/mcp-toolkit 的 revert_object。',
    {
      projectFilePath: z.string().describe('工程文件路径。'),
      objectPath: z.string().describe('要回滚的对象路径，例如 Application/PackML/02_Equipment/FB_PackML_Unit。'),
      checkpoint: z.string().optional().describe('检查点名称，省略 = 最新。'),
      applicationPath: z.string().optional().describe('可选应用路径。'),
    },
    async (args: { projectFilePath: string; objectPath: string; checkpoint?: string; applicationPath?: string }) => {
      const cp = loadCheckpoint(ctx, args.projectFilePath, args.checkpoint);
      const target = normalizePath(args.objectPath).toLowerCase();
      const oldMap: Record<string, TextObject> = cp.data.objects || {};
      const key = Object.keys(oldMap).find((k) => k.toLowerCase() === target || k.toLowerCase().endsWith('/' + target) || k.toLowerCase().endsWith(target));
      if (!key) return textResponse(`检查点中未找到对象: ${args.objectPath}`, true);
      const o = oldMap[key];
      const extra: Record<string, string> = {
        POU_FULL_PATH: pyRaw(toPouPath(key)),
        DECLARATION_CONTENT: pyTriple(o.declaration || ''),
        IMPLEMENTATION_CONTENT: pyTriple(o.implementation || ''),
        SET_DECLARATION: o.declaration !== undefined && o.declaration !== '' ? 'True' : 'False',
        SET_IMPLEMENTATION: o.implementation !== undefined && o.implementation !== '' ? 'True' : 'False',
      };
      if (extra.SET_DECLARATION === 'False' && extra.SET_IMPLEMENTATION === 'False') {
        return textResponse(`检查点中对象为空，无法回滚: ${toPouPath(key)}`, true);
      }
      const res = await runProjectScript('set_pou_code', { projectFilePath: args.projectFilePath, applicationPath: args.applicationPath }, extra, ['ensure_project_open', 'find_object_by_path']);
      const ok = res.success && res.output.includes('SCRIPT_SUCCESS');
      return textResponse(ok ? `已回滚对象: ${toPouPath(key)}（检查点 ${path.basename(cp.file, '.json')}）` : `回滚失败:\n${stripDebug(res.output || res.error || '')}`, !ok);
    }
  );

  addTool(
    'export_sources',
    '把工程全部文本对象导出为纯文本源码目录（每个对象 declaration/implementation 各一个 .st 文件，可纳入 Git）。对应 @codesys/mcp-toolkit 的 export_sources。',
    {
      projectFilePath: z.string().describe('工程文件路径。'),
      outputDir: z.string().optional().describe('导出目录；省略 = workspace/.metafacture-exports/<工程>/<时间戳>。'),
    },
    async (args: { projectFilePath: string; outputDir?: string }) => {
      const objects = await readAllObjects(ctx, args.projectFilePath);
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      const outDir = args.outputDir
        ? path.resolve(workspaceDir, args.outputDir)
        : path.join(workspaceDir, '.metafacture-exports', projectKey(args.projectFilePath), stamp);
      fs.mkdirSync(outDir, { recursive: true });
      let count = 0;
      for (const o of objects) {
        const rel = normalizePath(o.path).replace(/[^A-Za-z0-9_./-]+/g, '_');
        const fileBase = path.join(outDir, rel);
        fs.mkdirSync(path.dirname(fileBase), { recursive: true });
        if (o.declaration) {
          fs.writeFileSync(fileBase + '.decl.st', o.declaration, 'utf8');
          count++;
        }
        if (o.implementation) {
          fs.writeFileSync(fileBase + '.impl.st', o.implementation, 'utf8');
          count++;
        }
      }
      fs.writeFileSync(path.join(outDir, '_manifest.json'), JSON.stringify({ project: path.resolve(args.projectFilePath), exportedAt: new Date().toISOString(), objects: objects.map((o) => ({ path: o.path, kind: declareKind(o) })) }, null, 2), 'utf8');
      return textResponse(`源码已导出: ${outDir}\n对象数: ${objects.length}，文件数: ${count}`);
    }
  );

  addTool(
    'project_report',
    '生成工程交付摘要报告（Markdown）：工程信息、对象统计、任务列表、层级/类型清单与可选的编译状态快照。对应 @codesys/mcp-toolkit 的 project_report。',
    {
      projectFilePath: z.string().describe('工程文件路径。'),
      saveToFile: z.boolean().optional().describe('是否保存为 workspace/.metafacture-reports 下的 .md 文件，默认 true。'),
    },
    async (args: { projectFilePath: string; saveToFile?: boolean }) => {
      const objects = await readAllObjects(ctx, args.projectFilePath);
      const stats: Record<string, number> = {};
      for (const o of objects) {
        const k = declareKind(o);
        stats[k] = (stats[k] || 0) + 1;
      }
      let projectInfo = '';
      try {
        const infoRes = await runProjectScript('get_project_info', { projectFilePath: args.projectFilePath }, {}, ['ensure_project_open']);
        if (infoRes.success) projectInfo = stripDebug(infoRes.output).replace(/### [^#]+ ###/g, '').trim();
      } catch {
        projectInfo = '(工程信息读取失败)';
      }
      let tasks = '';
      try {
        const taskRes = await runProjectScript('list_tasks', { projectFilePath: args.projectFilePath }, {}, ['ensure_project_open']);
        if (taskRes.success) tasks = stripDebug(taskRes.output).slice(0, 4000);
      } catch {
        tasks = '(任务列表读取失败)';
      }
      const lines: string[] = [];
      lines.push(`# 工程报告：${path.basename(args.projectFilePath)}`);
      lines.push(`生成时间：${new Date().toISOString()}`);
      lines.push('');
      lines.push('## 工程信息');
      lines.push(projectInfo || '(无)');
      lines.push('');
      lines.push('## 文本对象统计');
      lines.push(`总计 ${objects.length} 个对象：` + Object.entries(stats).map(([k, v]) => `${k} ${v}`).join('，'));
      lines.push('');
      lines.push('## 对象清单');
      for (const o of objects) lines.push(`- ${toPouPath(o.path)} [${declareKind(o)}]`);
      if (tasks) {
        lines.push('');
        lines.push('## 任务');
        lines.push(tasks);
      }
      const md = lines.join('\n');
      let saved = '';
      if (args.saveToFile !== false) {
        const dir = path.join(workspaceDir, '.metafacture-reports');
        fs.mkdirSync(dir, { recursive: true });
        const file = path.join(dir, `${projectKey(args.projectFilePath)}_${new Date().toISOString().replace(/[:.]/g, '-')}.md`);
        fs.writeFileSync(file, md, 'utf8');
        saved = file;
      }
      return textResponse(saved ? `工程报告已生成: ${saved}\n\n${md.slice(0, 8000)}` : md.slice(0, 12000));
    }
  );

  addTool(
    'get_devices',
    '返回工程的设备树（Device / Plc Logic / Application 及其下设备节点，省略 Application 下 POU 明细）。对应 @codesys/mcp-toolkit 的 get_devices。',
    {
      projectFilePath: z.string().describe('工程文件路径。'),
    },
    async (args: { projectFilePath: string }) => {
      const res = await runProjectScript('get_project_structure', { projectFilePath: args.projectFilePath }, {}, ['ensure_project_open']);
      if (!(res.success && res.output.includes('SCRIPT_SUCCESS'))) {
        return textResponse(`读取设备树失败:\n${stripDebug(res.output || res.error || '')}`, true);
      }
      const lines = res.output.split(/\r?\n/);
      const out: string[] = [];
      let inDevice = false;
      let skipApplicationDepth = -1;
      for (const line of lines) {
        if (!inDevice) {
          if (/^\s*- Device\b/.test(line)) {
            inDevice = true;
            out.push(line);
          }
          continue;
        }
        if (/^\s*- /.test(line) && !/^\s+- /.test(line)) break;
        const indent = (line.match(/^\s*/) || [''])[0].length;
        if (skipApplicationDepth >= 0) {
          if (indent > skipApplicationDepth) continue;
          skipApplicationDepth = -1;
        }
        if (/^\s*- Application\b/.test(line)) {
          out.push(line);
          out.push(' '.repeat(indent + 2) + '- ...（应用内对象请用 get_project_structure / get_outline 查看）');
          skipApplicationDepth = indent;
          continue;
        }
        out.push(line);
      }
      return textResponse(out.length ? out.join('\n') : '未找到设备树。');
    }
  );

  addTool(
    'get_io_list',
    '导出并返回当前工程的 I/O 变量映射表（CSV 内容，来自 device.export_io_mappings_as_csv）。对应 @codesys/mcp-toolkit 的 get_io_list。',
    {
      projectFilePath: z.string().describe('工程文件路径。'),
      devicePath: z.string().optional().describe('可选：设备树路径，省略 = 第一个设备。'),
      maxRows: z.number().int().min(1).max(5000).optional().describe('最多返回行数，默认 500。'),
    },
    async (args: { projectFilePath: string; devicePath?: string; maxRows?: number }) => {
      const tmpDir = path.join(workspaceDir, '.metafacture-tmp');
      fs.mkdirSync(tmpDir, { recursive: true });
      const csvPath = path.join(tmpDir, `io_${Date.now()}.csv`);
      const res = await runProjectScript(
        'io_mappings_csv',
        { projectFilePath: args.projectFilePath },
        {
          DEVICE_PATH: args.devicePath ? normalizePath(args.devicePath) : '',
          CSV_PATH: pyRaw(csvPath),
          DIRECTION: 'export',
        },
        ['ensure_project_open', 'find_object_by_path', 'find_device_object'],
        60000
      );
      if (!(res.success && res.output.includes('SCRIPT_SUCCESS'))) {
        return textResponse(`导出 I/O 映射失败:\n${stripDebug(res.output || res.error || '')}`, true);
      }
      if (!fs.existsSync(csvPath)) return textResponse('导出完成但未生成 CSV 文件（可能当前设备没有 I/O 映射）。');
      const text = fs.readFileSync(csvPath, 'utf8').replace(/^\uFEFF/, '');
      const rows = text.split(/\r?\n/).filter((l) => l.trim().length > 0);
      const maxRows = args.maxRows ?? 500;
      const shown = rows.slice(0, maxRows).join('\n');
      return textResponse(`I/O 映射（${Math.max(0, rows.length - 1)} 行）:\n${shown}${rows.length > maxRows ? `\n...（已截断，共 ${rows.length} 行）` : ''}`);
    }
  );

  addTool(
    'sim_test',
    '在在线/仿真应用中运行通用测试序列：write/force/unforce 写入变量、wait 等待、expect 断言（支持 tolerane 数值容差）、read 读取。返回逐步或逐断言 PASS/FAIL 表。对应 @codesys/mcp-toolkit 的 codesys_sim_test（在线连接需预先 set_simulation_mode/connect）。',
    {
      projectFilePath: z.string().describe('工程文件路径。'),
      applicationPath: z.string().optional().describe('可选应用路径。'),
      stopOnError: z.boolean().optional().describe('断言失败或步骤失败时是否立即停止，默认 false。'),
      steps: z
        .array(
          z.object({
            action: z.enum(['write', 'force', 'unforce', 'wait', 'expect', 'read']).optional().describe('步骤类型，默认 expect。'),
            assignments: z.array(z.object({ expression: z.string(), value: z.string() })).optional().describe('write/force 用的赋值列表。'),
            expressions: z.array(z.string()).optional().describe('read/unforce 用的变量列表。'),
            expression: z.string().optional().describe('expect/read 的单个变量表达式。'),
            expected: z.string().optional().describe('expect 期望值，例如 TRUE / 12 / Idle。'),
            tolerance: z.number().optional().describe('expect 数值比较容差。'),
            durationMs: z.number().int().min(1).max(60000).optional().describe('wait 毫秒数。'),
            label: z.string().optional().describe('步骤标签。'),
          })
        )
        .min(1)
        .describe('测试步骤数组。'),
    },
    async (args: { projectFilePath: string; applicationPath?: string; stopOnError?: boolean; steps: any[] }) => {
      const table: Array<{ step: string; status: string; detail: string }> = [];
      let failed = false;
      const runOnline = async (script: string, extra: Record<string, string>) =>
        runProjectScript(script, { projectFilePath: args.projectFilePath, applicationPath: args.applicationPath }, extra, onlineHelpers, 120000);
      for (let i = 0; i < args.steps.length; i++) {
        const s = args.steps[i];
        const action = s.action || 'expect';
        const label = s.label || `#${i + 1} ${action}`;
        if (failed && args.stopOnError) {
          table.push({ step: label, status: 'SKIP', detail: '前面步骤失败，已停止' });
          continue;
        }
        try {
          if (action === 'wait') {
            await new Promise((r) => setTimeout(r, s.durationMs ?? 1000));
            table.push({ step: label, status: 'PASS', detail: `等待 ${s.durationMs ?? 1000} ms` });
          } else if (action === 'write' || action === 'force') {
            if (!s.assignments || s.assignments.length === 0) throw new Error('缺少 assignments');
            const res = await runOnline(action === 'write' ? 'write_variables' : 'force_variables', { ASSIGNMENTS_PY: pyAssignments(s.assignments) });
            if (!(res.success && res.output.includes('SCRIPT_SUCCESS'))) throw new Error(stripDebug(res.output || res.error || '执行失败'));
            table.push({ step: label, status: 'PASS', detail: `已${action === 'write' ? '写入' : '强制'} ${s.assignments.length} 个变量` });
          } else if (action === 'unforce') {
            const res = await runOnline('unforce_variables', { EXPRESSIONS_PY: pyStrList(s.expressions ?? []), RESTORE: 'False' });
            if (!(res.success && res.output.includes('SCRIPT_SUCCESS'))) throw new Error(stripDebug(res.output || res.error || '执行失败'));
            table.push({ step: label, status: 'PASS', detail: `已取消强制 ${s.expressions?.length ?? 0} 个表达式` });
          } else if (action === 'read' || action === 'expect') {
            const exprs: string[] = action === 'read' ? (s.expressions || (s.expression ? [s.expression] : [])) : [s.expression || ''];
            if (exprs.length === 0 || exprs.some((e) => !e)) throw new Error('缺少 expression/expressions');
            const res = await runOnline('read_variables', { EXPRESSIONS_PY: pyStrList(exprs) });
            if (!(res.success && res.output.includes('SCRIPT_SUCCESS'))) throw new Error(stripDebug(res.output || res.error || '读取失败'));
            if (action === 'read') {
              const vals = exprs.map((e) => `${e} = ${valueFromReadOutput(res.output, e) ?? '<未找到>'}`).join('; ');
              table.push({ step: label, status: 'PASS', detail: vals });
            } else {
              const actual = valueFromReadOutput(res.output, exprs[0]);
              if (actual === null) throw new Error(`无法从读取输出解析 ${exprs[0]}`);
              if (s.expected === undefined) throw new Error('expect 步骤缺少 expected');
              const ok = valuesEqual(actual, s.expected, s.tolerance);
              table.push({
                step: label,
                status: ok ? 'PASS' : 'FAIL',
                detail: `${exprs[0]} 期望=${s.expected} 实际=${actual}${s.tolerance !== undefined ? ` (容差 ${s.tolerance})` : ''}`,
              });
              if (!ok) failed = true;
            }
          } else {
            throw new Error(`未知步骤类型: ${action}`);
          }
        } catch (err) {
          failed = true;
          table.push({ step: label, status: 'FAIL', detail: err instanceof Error ? err.message : String(err) });
        }
      }
      const pass = table.filter((r) => r.status === 'PASS').length;
      const fail = table.filter((r) => r.status === 'FAIL').length;
      const lines = [`测试结果: ${pass} 通过 / ${fail} 失败 / ${table.length} 步`, '', '| 步骤 | 结果 | 详情 |', '|---|---|---|'];
      for (const r of table) lines.push(`| ${r.step.replace(/\|/g, '\\|')} | ${r.status} | ${r.detail.replace(/\|/g, '\\|')} |`);
      return textResponse(lines.join('\n'), fail > 0);
    }
  );

  addTool(
    'create_graphical',
    '从结构化描述创建图形化 POU：LD 梯形图 {rungs:[{when,then:[{coil,kind}]}]}、FBD {networks:[{expr,to,assign}]}、SFC {steps|chart}、CFC {elements,wires,pages}，生成 PLCopenXML 导入 MetaFacture/CODESYS 自动绘制，并写入声明代码。支持 replace。对应 @codesys/mcp-toolkit 的 create_graphical。',
    {
      projectFilePath: z.string().describe('工程文件路径。'),
      name: z.string().describe('POU 名称（须与声明里的名称一致）。'),
      declaration: z.string().describe('ST 声明，例如 PROGRAM LD_Motor\\nVAR ... END_VAR 或 FUNCTION_BLOCK FB_X ...'),
      ladder: z.any().optional().describe('梯形图描述。'),
      fbd: z.any().optional().describe('FBD 描述。'),
      cfc: z.any().optional().describe('CFC 描述（elements/wires/pages 或 fbd 的 networks）。'),
      sfc: z.any().optional().describe('SFC 描述（steps 或 chart）。'),
      kind: z.string().optional().describe('可选语言提示：ld/ladder/fbd/cfc/sfc。'),
      parent: z.string().optional().describe('父对象路径，默认 Application。'),
      replace: z.boolean().optional().describe('是否先删除同名 POU 再创建，默认 false。'),
    },
    async (args: {
      projectFilePath: string;
      name: string;
      declaration: string;
      ladder?: any;
      fbd?: any;
      cfc?: any;
      sfc?: any;
      kind?: string;
      parent?: string;
      replace?: boolean;
    }) => {
      const g = require('./vendor/graphical');
      const cfcMod = require('./vendor/cfc');
      const kinds = [args.ladder && 'ladder', args.fbd && 'fbd', args.cfc && 'cfc', args.sfc && 'sfc'].filter(Boolean);
      if (kinds.length !== 1) return textResponse('ladder / fbd / cfc / sfc 必须且只能提供其中一种。', true);
      const head = /^\s*(?:(?:\{[^}]*\}|\(\*[\s\S]*?\*\)|\/\/[^\n]*)\s*)*(PROGRAM|FUNCTION_BLOCK)\s+([A-Za-z_][A-Za-z0-9_]*)/i.exec(args.declaration);
      if (!head) return textResponse('declaration 必须以 PROGRAM 或 FUNCTION_BLOCK 加名称开头。', true);
      if (head[2].toLowerCase() !== args.name.toLowerCase()) {
        return textResponse(`declaration 中的名称 ${head[2]} 与 name ${args.name} 不一致。`, true);
      }
      const pouType = head[1].toUpperCase() === 'PROGRAM' ? 'program' : 'functionBlock';
      let xml: string;
      try {
        if (args.sfc) {
          const problems: string[] = g.sfcProblems(args.sfc);
          if (problems.length) return textResponse('SFC 描述无效:\n' + problems.join('\n'), true);
          xml = g.sfcXml(args.name, pouType, args.sfc);
        } else if (args.cfc) {
          const chart = cfcMod.planCfc('elements' in args.cfc ? args.cfc : g.networksToChart(args.cfc));
          xml = cfcMod.cfcChartXml(args.name, pouType, chart);
        } else if (args.fbd) {
          xml = g.fbdXml(args.name, pouType, args.fbd);
        } else {
          xml = g.ladderXml(args.name, pouType, args.ladder);
        }
      } catch (err) {
        return textResponse(`生成图形化 XML 失败: ${err instanceof Error ? err.message : String(err)}`, true);
      }
      const parent = (args.parent || 'Application').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
      const fullPath = `${parent}/${args.name}`;
      const tmpDir = path.join(workspaceDir, '.metafacture-tmp');
      fs.mkdirSync(tmpDir, { recursive: true });
      const xmlFile = path.join(tmpDir, `graphical_${args.name}_${Date.now()}.xml`);
      fs.writeFileSync(xmlFile, xml, 'utf8');
      if (args.replace) {
        await runProjectScript('delete_object', { projectFilePath: args.projectFilePath }, { OBJECT_PATH: pyRaw(fullPath) }, ['ensure_project_open', 'find_object_by_path'], 30000).catch(() => undefined);
        await runProjectScript('delete_object', { projectFilePath: args.projectFilePath }, { OBJECT_PATH: pyRaw(args.name) }, ['ensure_project_open', 'find_object_by_path'], 30000).catch(() => undefined);
      }
      const imp = await runProjectScript(
        'import_plcopen_xml',
        { projectFilePath: args.projectFilePath },
        { IMPORT_PATH: pyRaw(xmlFile), IMPORT_FOLDER_STRUCTURE: 'False', PARENT_OBJECT_PATH: pyRaw(parent === 'Application' ? '' : parent) },
        ['ensure_project_open', 'find_object_by_path'],
        120000
      );
      if (!(imp.success && imp.output.includes('SCRIPT_SUCCESS'))) {
        return textResponse(`导入图形化 POU 失败:\n${stripDebug(imp.output || imp.error || '')}`, true);
      }
      // The PLCopenXML import creates the POU with an empty interface; write the
      // caller's full ST declaration (VAR blocks etc.) so the diagram's variables resolve.
      const fullPouPath = `${parent}/${args.name}`;
      const setRes = await runProjectScript(
        'set_pou_code',
        { projectFilePath: args.projectFilePath },
        {
          POU_FULL_PATH: pyRaw(fullPouPath),
          DECLARATION_CONTENT: pyTriple(args.declaration),
          IMPLEMENTATION_CONTENT: pyTriple(''),
          SET_DECLARATION: 'True',
          SET_IMPLEMENTATION: 'False',
        },
        ['ensure_project_open', 'find_object_by_path'],
        60000
      );
      if (!(setRes.success && setRes.output.includes('SCRIPT_SUCCESS'))) {
        return textResponse(`图形化 POU 已导入，但写入声明代码失败:\n${stripDebug(setRes.output || setRes.error || '')}`, true);
      }
      const label = kinds[0] === 'ladder' ? 'LD' : String(kinds[0]).toUpperCase();
      return textResponse(
        `已创建图形化 POU: ${args.name}（${label}）。PLCopen XML 已导入，声明代码（含 VAR 块）已写入并保存，请调用 compile_project 验证。`
      );
    }
  );

  // ---------- Trace（轮询采样版，对应 trace_setup / trace_record） ----------
  const traceDir = (projectFilePath: string) => path.join(workspaceDir, '.metafacture-traces', projectKey(projectFilePath));

  addTool(
    'trace_setup',
    '保存一个变量轨迹配置（表达式列表、采样周期）到 workspace/.metafacture-traces，供 trace_record 使用。对应 @codesys/mcp-toolkit 的 trace_setup。',
    {
      projectFilePath: z.string().describe('工程文件路径。'),
      expressions: z.array(z.string().min(1)).min(1).describe('要记录的变量表达式列表。'),
      sampleMs: z.number().int().min(50).max(5000).optional().describe('采样周期毫秒，默认 200。'),
      name: z.string().optional().describe('轨迹配置名，默认 default。'),
    },
    async (args: { projectFilePath: string; expressions: string[]; sampleMs?: number; name?: string }) => {
      const dir = traceDir(args.projectFilePath);
      fs.mkdirSync(dir, { recursive: true });
      const name = (args.name || 'default').replace(/[^A-Za-z0-9_.-]+/g, '_');
      const file = path.join(dir, `${name}.setup.json`);
      fs.writeFileSync(file, JSON.stringify({ name, expressions: args.expressions, sampleMs: args.sampleMs ?? 200, savedAt: new Date().toISOString() }, null, 2), 'utf8');
      return textResponse(`轨迹配置已保存: ${file}\n变量数: ${args.expressions.length}，采样周期: ${args.sampleMs ?? 200} ms`);
    }
  );

  addTool(
    'trace_record',
    '在线轮询记录变量轨迹（ScriptEngine 不支持采样环，采用定时 read_variables 采样），结果保存为 JSON/CSV 并返回摘要。对应 @codesys/mcp-toolkit 的 trace_record。',
    {
      projectFilePath: z.string().describe('工程文件路径。'),
      applicationPath: z.string().optional().describe('可选应用路径。'),
      expressions: z.array(z.string().min(1)).optional().describe('变量表达式；省略则读取同名 trace_setup 配置。'),
      name: z.string().optional().describe('轨迹配置名，默认 default。'),
      durationMs: z.number().int().min(200).max(60000).optional().describe('记录时长毫秒，默认 2000。'),
      sampleMs: z.number().int().min(50).max(5000).optional().describe('采样周期毫秒，默认 200（或配置值）。'),
    },
    async (args: { projectFilePath: string; applicationPath?: string; expressions?: string[]; name?: string; durationMs?: number; sampleMs?: number }) => {
      const dir = traceDir(args.projectFilePath);
      const name = (args.name || 'default').replace(/[^A-Za-z0-9_.-]+/g, '_');
      let expressions = args.expressions;
      let sampleMs = args.sampleMs;
      const setupFile = path.join(dir, `${name}.setup.json`);
      if ((!expressions || expressions.length === 0) && fs.existsSync(setupFile)) {
        const setup = JSON.parse(fs.readFileSync(setupFile, 'utf8'));
        expressions = setup.expressions;
        if (!sampleMs) sampleMs = setup.sampleMs;
      }
      if (!expressions || expressions.length === 0) return textResponse('缺少 expressions，且没有找到对应的 trace_setup 配置。', true);
      const interval = sampleMs ?? 200;
      const duration = args.durationMs ?? 2000;
      const start = Date.now();
      const samples: Array<Record<string, string | number>> = [];
      while (Date.now() - start < duration) {
        const res = await runProjectScript(
          'read_variables',
          { projectFilePath: args.projectFilePath, applicationPath: args.applicationPath },
          { EXPRESSIONS_PY: pyStrList(expressions) },
          onlineHelpers,
          60000
        );
        if (!(res.success && res.output.includes('SCRIPT_SUCCESS'))) {
          return textResponse(`采样失败:\n${stripDebug(res.output || res.error || '')}`, true);
        }
        const row: Record<string, string | number> = { t_ms: Date.now() - start };
        for (const expr of expressions) row[expr] = valueFromReadOutput(res.output, expr) ?? '';
        samples.push(row);
        const remaining = duration - (Date.now() - start);
        if (remaining <= 0) break;
        await new Promise((r) => setTimeout(r, Math.min(interval, remaining)));
      }
      fs.mkdirSync(dir, { recursive: true });
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      const jsonFile = path.join(dir, `${name}_${stamp}.json`);
      fs.writeFileSync(jsonFile, JSON.stringify({ project: args.projectFilePath, expressions, sampleMs: interval, samples }, null, 2), 'utf8');
      const csvFile = jsonFile.replace(/\.json$/, '.csv');
      const header = ['t_ms', ...expressions];
      const csvLines = [header.join(',')];
      for (const row of samples) csvLines.push(header.map((h) => `"${String(row[h] ?? '').replace(/"/g, '""')}"`).join(','));
      fs.writeFileSync(csvFile, csvLines.join('\n'), 'utf8');
      const shown = samples.slice(0, 20).map((r) => JSON.stringify(r)).join('\n');
      return textResponse(`轨迹记录完成: ${samples.length} 个采样点，${expressions.length} 个变量。\nJSON: ${jsonFile}\nCSV: ${csvFile}\n\n前 20 条:\n${shown}${samples.length > 20 ? '\n...' : ''}`);
    }
  );

  // ---------- Debug（轮询观察版；ScriptEngine 不开放原生断点/单步） ----------
  const debugFile = (projectFilePath: string) => path.join(workspaceDir, '.metafacture-debug', `${projectKey(projectFilePath)}.json`);
  const readDebugPoints = (projectFilePath: string): any[] => {
    const file = debugFile(projectFilePath);
    if (!fs.existsSync(file)) return [];
    try {
      return JSON.parse(fs.readFileSync(file, 'utf8')).breakpoints || [];
    } catch {
      return [];
    }
  };
  const writeDebugPoints = (projectFilePath: string, points: any[]) => {
    const file = debugFile(projectFilePath);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ project: path.resolve(projectFilePath), breakpoints: points }, null, 2), 'utf8');
  };

  addTool(
    'debug_status',
    '读取当前在线应用运行状态与已保存的观察断点。对应 @codesys/mcp-toolkit 的 debug_status（ScriptEngine 版：状态 + 轮询观察）。',
    {
      projectFilePath: z.string().describe('工程文件路径。'),
      applicationPath: z.string().optional().describe('可选应用路径。'),
    },
    async (args: { projectFilePath: string; applicationPath?: string }) => {
      const res = await runProjectScript('get_application_state', args, {}, ['ensure_project_open', 'select_application'], 60000);
      const state = res.success ? stripDebug(res.output).slice(0, 2000) : `(状态读取失败: ${stripDebug(res.output || res.error || '')})`;
      const bps = readDebugPoints(args.projectFilePath);
      return textResponse(`应用状态:\n${state}\n\n观察断点（${bps.length}）:\n${bps.map((b) => `- ${b.expression} ${b.operator || 'any-change'} ${b.expected ?? ''}`).join('\n') || '(无)'}`);
    }
  );

  addTool(
    'breakpoint_set',
    '设置观察断点（轮询监测表达式是否满足条件；不使 PLC 暂停）。对应 @codesys/mcp-toolkit 的 breakpoint_set。',
    {
      projectFilePath: z.string().describe('工程文件路径。'),
      expression: z.string().min(1).describe('变量表达式。'),
      expected: z.string().optional().describe('可选：期望值；省略表示任意变化。'),
      operator: z.enum(['equals', 'notEquals', 'change']).optional().describe('条件类型，默认 change。'),
      description: z.string().optional().describe('说明。'),
    },
    async (args: { projectFilePath: string; expression: string; expected?: string; operator?: 'equals' | 'notEquals' | 'change'; description?: string }) => {
      const points = readDebugPoints(args.projectFilePath).filter((p) => p.expression !== args.expression);
      points.push({ expression: args.expression, expected: args.expected, operator: args.operator || 'change', description: args.description || '' });
      writeDebugPoints(args.projectFilePath, points);
      return textResponse(`观察断点已设置: ${args.expression} (${args.operator || 'change'}${args.expected !== undefined ? ' ' + args.expected : ''})`);
    }
  );

  addTool(
    'breakpoint_on_change',
    '轮询观察某变量表达式，直到值变化（或达到超时）后返回变化前后值。对应 @codesys/mcp-toolkit 的 breakpoint_on_change（轮询版，不暂停 PLC）。',
    {
      projectFilePath: z.string().describe('工程文件路径。'),
      expression: z.string().min(1).describe('变量表达式。'),
      applicationPath: z.string().optional().describe('可选应用路径。'),
      timeoutMs: z.number().int().min(200).max(120000).optional().describe('超时毫秒，默认 5000。'),
      pollMs: z.number().int().min(50).max(5000).optional().describe('轮询间隔毫秒，默认 200。'),
    },
    async (args: { projectFilePath: string; expression: string; applicationPath?: string; timeoutMs?: number; pollMs?: number }) => {
      const readOnce = async (): Promise<string | null> => {
        const res = await runProjectScript(
          'read_variables',
          { projectFilePath: args.projectFilePath, applicationPath: args.applicationPath },
          { EXPRESSIONS_PY: pyStrList([args.expression]) },
          onlineHelpers,
          60000
        );
        if (!(res.success && res.output.includes('SCRIPT_SUCCESS'))) throw new Error(stripDebug(res.output || res.error || '读取失败'));
        return valueFromReadOutput(res.output, args.expression);
      };
      const initial = await readOnce();
      const start = Date.now();
      const timeout = args.timeoutMs ?? 5000;
      const poll = args.pollMs ?? 200;
      while (Date.now() - start < timeout) {
        await new Promise((r) => setTimeout(r, poll));
        const current = await readOnce();
        if (current !== initial) {
          return textResponse(`变量已变化: ${args.expression}\n变化前: ${initial}\n变化后: ${current}\n耗时: ${Date.now() - start} ms`);
        }
      }
      return textResponse(`超时（${timeout} ms）未检测到变化: ${args.expression} = ${initial}`);
    }
  );

  addTool(
    'breakpoint_clear',
    '清除全部观察断点或指定表达式的观察断点。对应 @codesys/mcp-toolkit 的 breakpoint_clear。',
    {
      projectFilePath: z.string().describe('工程文件路径。'),
      expression: z.string().optional().describe('要清除的表达式；省略 = 清除全部。'),
    },
    async (args: { projectFilePath: string; expression?: string }) => {
      if (!args.expression) {
        writeDebugPoints(args.projectFilePath, []);
        return textResponse('已清除全部观察断点。');
      }
      const before = readDebugPoints(args.projectFilePath);
      const after = before.filter((p) => p.expression !== args.expression);
      writeDebugPoints(args.projectFilePath, after);
      return textResponse(`已清除 ${before.length - after.length} 个断点: ${args.expression}`);
    }
  );

  addTool(
    'debug_watch',
    '读取若干观察表达式的当前值（在线）。对应 @codesys/mcp-toolkit 的 debug_watch。',
    {
      projectFilePath: z.string().describe('工程文件路径。'),
      expressions: z.array(z.string().min(1)).min(1).describe('观察表达式列表。'),
      applicationPath: z.string().optional().describe('可选应用路径。'),
    },
    async (args: { projectFilePath: string; expressions: string[]; applicationPath?: string }) => {
      const res = await runProjectScript(
        'read_variables',
        { projectFilePath: args.projectFilePath, applicationPath: args.applicationPath },
        { EXPRESSIONS_PY: pyStrList(args.expressions) },
        onlineHelpers,
        60000
      );
      if (!(res.success && res.output.includes('SCRIPT_SUCCESS'))) return textResponse(`读取失败:\n${stripDebug(res.output || res.error || '')}`, true);
      const lines = args.expressions.map((e) => `${e} = ${valueFromReadOutput(res.output, e) ?? '<未找到>'}`);
      return textResponse(`观察值:\n${lines.join('\n')}`);
    }
  );

  for (const [name, desc] of [
    ['debug_step', '单步执行（ScriptEngine 不开放 IDE 调试器单步控制，会返回明确说明）。'],
    ['debug_continue', '继续运行（ScriptEngine 不开放 IDE 调试器继续控制，会返回明确说明）。'],
  ] as Array<[string, string]>) {
    addTool(name, desc + ' 对应 @codesys/mcp-toolkit 的 ' + name + '。', { projectFilePath: z.string().describe('工程文件路径。') }, async () => {
      return textResponse(
        `${name}: MetaFacture ScriptEngine 未公开 IDE 调试器单步/继续接口（属 @codesys/mcp-toolkit 标注 experimental 的未公开服务）。可改用 breakpoint_on_change / debug_watch / trace_record 做轮询观察，或读取 application 状态。`,
        true
      );
    });
  }

  // ---------- Alarms（工程级报警登记与轮询；对应 alarm_* / create_alarm_history） ----------
  const alarmFile = (projectFilePath: string) => path.join(workspaceDir, '.metafacture-alarms', `${projectKey(projectFilePath)}.json`);
  const alarmHistoryFile = (projectFilePath: string) => path.join(workspaceDir, '.metafacture-alarms', `${projectKey(projectFilePath)}_history.json`);
  const loadAlarms = (projectFilePath: string): any[] => {
    const f = alarmFile(projectFilePath);
    if (!fs.existsSync(f)) return [];
    try {
      return JSON.parse(fs.readFileSync(f, 'utf8')).alarms || [];
    } catch {
      return [];
    }
  };
  const saveAlarms = (projectFilePath: string, alarms: any[]) => {
    const f = alarmFile(projectFilePath);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, JSON.stringify({ project: path.resolve(projectFilePath), alarms }, null, 2), 'utf8');
  };

  addTool(
    'alarm_list',
    '列出/登记/删除工程报警条目（id、文本、表达式、确认表达式、等级），保存于 workspace/.metafacture-alarms。对应 @codesys/mcp-toolkit 的 alarm_list。',
    {
      projectFilePath: z.string().describe('工程文件路径。'),
      action: z.enum(['list', 'add', 'remove']).optional().describe('操作：list 默认，add 添加，remove 删除。'),
      id: z.string().optional().describe('报警 id（remove 必填；add 可指定）。'),
      text: z.string().optional().describe('报警文本（add）。'),
      expression: z.string().optional().describe('报警 BOOL 表达式（add）。'),
      ackExpression: z.string().optional().describe('确认复位表达式（add，可选）。'),
      severity: z.enum(['info', 'warning', 'error', 'critical']).optional().describe('等级（add，默认 error）。'),
    },
    async (args: any) => {
      let alarms = loadAlarms(args.projectFilePath);
      const action = args.action || 'list';
      if (action === 'add') {
        if (!args.expression) return textResponse('action=add 需要 expression。', true);
        const id = args.id || `ALM_${alarms.length + 1}`;
        alarms = alarms.filter((a) => a.id !== id);
        alarms.push({ id, text: args.text || id, expression: args.expression, ackExpression: args.ackExpression || '', severity: args.severity || 'error', createdAt: new Date().toISOString() });
        saveAlarms(args.projectFilePath, alarms);
        return textResponse(`报警条目已添加: ${id} -> ${args.expression}`);
      }
      if (action === 'remove') {
        if (!args.id) return textResponse('action=remove 需要 id。', true);
        const before = alarms.length;
        alarms = alarms.filter((a) => a.id !== args.id);
        saveAlarms(args.projectFilePath, alarms);
        return textResponse(`已删除 ${before - alarms.length} 条报警: ${args.id}`);
      }
      if (alarms.length === 0) return textResponse('当前工程尚未登记报警条目。可用 action=add 添加 {id,text,expression,ackExpression?,severity?}。');
      const lines = alarms.map((a) => `- ${a.id} [${a.severity}] ${a.text} | ${a.expression}${a.ackExpression ? ' | ack: ' + a.ackExpression : ''}`);
      return textResponse(`已登记报警（${alarms.length}）:\n${lines.join('\n')}`);
    }
  );

  addTool(
    'alarm_status',
    '在线读取已登记报警表达式的当前值，判断活动报警，并追加历史快照。对应 @codesys/mcp-toolkit 的 alarm_status。',
    {
      projectFilePath: z.string().describe('工程文件路径。'),
      applicationPath: z.string().optional().describe('可选应用路径。'),
    },
    async (args: { projectFilePath: string; applicationPath?: string }) => {
      const alarms = loadAlarms(args.projectFilePath);
      if (alarms.length === 0) return textResponse('尚未登记报警条目；请先 alarm_list action=add。');
      const res = await runProjectScript(
        'read_variables',
        { projectFilePath: args.projectFilePath, applicationPath: args.applicationPath },
        { EXPRESSIONS_PY: pyStrList(alarms.map((a) => a.expression)) },
        onlineHelpers,
        60000
      );
      if (!(res.success && res.output.includes('SCRIPT_SUCCESS'))) return textResponse(`读取报警状态失败:\n${stripDebug(res.output || res.error || '')}`, true);
      const now = new Date().toISOString();
      const rows = alarms.map((a) => {
        const val = valueFromReadOutput(res.output, a.expression) ?? '';
        const boolVal = /^(true|1)$/i.test(stripIecPrefix(val));
        return { ...a, value: val, active: boolVal };
      });
      const histFile = alarmHistoryFile(args.projectFilePath);
      fs.mkdirSync(path.dirname(histFile), { recursive: true });
      let hist: any[] = [];
      if (fs.existsSync(histFile)) {
        try {
          hist = JSON.parse(fs.readFileSync(histFile, 'utf8')).snapshots || [];
        } catch {
          hist = [];
        }
      }
      hist.push({ time: now, active: rows.filter((r) => r.active).map((r) => r.id) });
      fs.writeFileSync(histFile, JSON.stringify({ project: path.resolve(args.projectFilePath), snapshots: hist.slice(-500) }, null, 2), 'utf8');
      const activeCount = rows.filter((r) => r.active).length;
      return textResponse(
        `报警状态（${now}）：活动 ${activeCount} / 共 ${rows.length}\n` +
          rows.map((r) => `${r.active ? 'ALARM' : '  OK '} | ${r.id} [${r.severity}] ${r.text} | ${r.expression}=${r.value}`).join('\n')
      );
    }
  );

  addTool(
    'alarm_acknowledge',
    '确认指定报警：若配置了 ackExpression 则写入 TRUE，否则将报警表达式写为 FALSE（需人工确认安全后再用）。对应 @codesys/mcp-toolkit 的 alarm_acknowledge。',
    {
      projectFilePath: z.string().describe('工程文件路径。'),
      id: z.string().min(1).describe('报警 id。'),
      applicationPath: z.string().optional().describe('可选应用路径。'),
    },
    async (args: { projectFilePath: string; id: string; applicationPath?: string }) => {
      const entry = loadAlarms(args.projectFilePath).find((a) => a.id === args.id);
      if (!entry) return textResponse(`未找到报警 id: ${args.id}`, true);
      const target = entry.ackExpression || entry.expression;
      const value = entry.ackExpression ? 'TRUE' : 'FALSE';
      const res = await runProjectScript(
        'write_variables',
        { projectFilePath: args.projectFilePath, applicationPath: args.applicationPath },
        { ASSIGNMENTS_PY: pyAssignments([{ expression: target, value }]) },
        onlineHelpers,
        60000
      );
      const ok = res.success && res.output.includes('SCRIPT_SUCCESS');
      return textResponse(ok ? `已确认报警 ${args.id}: ${target} := ${value}` : `确认失败:\n${stripDebug(res.output || res.error || '')}`, !ok);
    }
  );

  addTool(
    'alarm_history',
    '读取报警历史快照（由 alarm_status 自动追加）。对应 @codesys/mcp-toolkit 的 alarm_history。',
    {
      projectFilePath: z.string().describe('工程文件路径。'),
      limit: z.number().int().min(1).max(200).optional().describe('最多返回最近 N 条，默认 50。'),
    },
    async (args: { projectFilePath: string; limit?: number }) => {
      const f = alarmHistoryFile(args.projectFilePath);
      if (!fs.existsSync(f)) return textResponse('暂无报警历史。');
      const data = JSON.parse(fs.readFileSync(f, 'utf8'));
      const snaps = (data.snapshots || []).slice(-(args.limit ?? 50));
      return textResponse(`报警历史（最近 ${snaps.length} 条）:\n` + snaps.map((s: any) => `${s.time} | active: ${(s.active || []).join(', ') || '(none)'}`).join('\n'));
    }
  );

  addTool(
    'create_alarm_history',
    '初始化（或清空后重建）报警历史文件。对应 @codesys/mcp-toolkit 的 create_alarm_history。',
    { projectFilePath: z.string().describe('工程文件路径。') },
    async (args: { projectFilePath: string }) => {
      const f = alarmHistoryFile(args.projectFilePath);
      fs.mkdirSync(path.dirname(f), { recursive: true });
      fs.writeFileSync(f, JSON.stringify({ project: path.resolve(args.projectFilePath), snapshots: [], createdAt: new Date().toISOString() }, null, 2), 'utf8');
      return textResponse(`报警历史已初始化: ${f}`);
    }
  );

  // ---------- HMI 便捷工具（原生 Visu 由既有 visu_* 工具生成；这里补齐列表/删除/模板） ----------
  addTool(
    'hmi_list',
    '列出工程中的 Visualization/Visu 页面对象。对应 @codesys/mcp-toolkit 的 hmi_list。',
    { projectFilePath: z.string().describe('工程文件路径。') },
    async (args: { projectFilePath: string }) => {
      const res = await runProjectScript('get_project_structure', { projectFilePath: args.projectFilePath }, {}, ['ensure_project_open']);
      if (!(res.success && res.output.includes('SCRIPT_SUCCESS'))) return textResponse(`读取工程结构失败:\n${stripDebug(res.output || res.error || '')}`, true);
      const matches = res.output.split(/\r?\n/).filter((l) => /visu|visuali[sz]/i.test(l));
      return textResponse(matches.length ? `Visio/Visu 相关对象（${matches.length} 行）:\n${matches.join('\n')}` : '未找到 Visualization 对象。');
    }
  );

  addTool(
    'hmi_delete_screen',
    '删除一个原生 Visu 页面对象（等价于 delete_object；不可撤销，建议先 checkpoint）。对应 @codesys/mcp-toolkit 的 hmi_delete_screen。',
    {
      projectFilePath: z.string().describe('工程文件路径。'),
      name: z.string().min(1).describe('Visu 对象名或完整路径。'),
    },
    async (args: { projectFilePath: string; name: string }) => {
      const full = args.name.replace(/\\/g, '/').includes('/') ? args.name : `Application/${args.name}`;
      const res = await runProjectScript('delete_object', { projectFilePath: args.projectFilePath }, { OBJECT_PATH: pyRaw(full) }, ['ensure_project_open', 'find_object_by_path'], 60000);
      const ok = res.success && res.output.includes('SCRIPT_SUCCESS');
      return textResponse(ok ? `已删除 Visu 对象: ${full}` : `删除失败:\n${stripDebug(res.output || res.error || '')}`, !ok);
    }
  );

  addTool(
    'hmi_template',
    '返回一份 Apple HIG 风格的原生 Visu 页面 JSON 模板（圆角卡片、Header、按钮、数值框），可交给 visu_sync_pages 导入。对应 @codesys/mcp-toolkit 的 hmi_template。',
    {
      title: z.string().optional().describe('页面标题，默认 “示例页面 / Demo Page”。'),
      width: z.number().int().min(640).max(3840).optional().describe('宽度，默认 1440。'),
      height: z.number().int().min(480).max(2160).optional().describe('高度，默认 900。'),
    },
    async (args: { title?: string; width?: number; height?: number }) => {
      const w = args.width ?? 1440;
      const h = args.height ?? 900;
      const template = {
        name: 'Visu_Demo',
        width: w,
        height: h,
        background: '#F5F5F7',
        designTheme: 'apple-light',
        elements: [
          { type: 'rectangle', name: 'Card1', x: 240, y: 120, width: 520, height: 260, shape: 'rounded', cornerRadius: 16, fill: '#FFFFFF', frame: '#E5E5EA', borderWidth: 1 },
          { type: 'label', name: 'Title', x: 268, y: 144, width: 460, height: 28, text: args.title || '示例页面 / Demo Page', fontSize: 20, fontColor: '#1D1D1F', fill: 'transparent', frame: 'transparent' },
          { type: 'textfield', name: 'Value', x: 268, y: 196, width: 220, height: 40, text: '%.1f', textVar: 'GVL_HMI.MachSpeed', fontSize: 16, fill: '#FFFFFF', frame: '#E5E5EA' },
          { type: 'button', name: 'Start', x: 268, y: 260, width: 160, height: 44, text: '启动 Start', tapVar: 'GVL_HMI.CmdStart', fill: '#EAFBF0', frame: '#34C759', fontColor: '#1B8F3A', fontSize: 14 },
          { type: 'button', name: 'Stop', x: 444, y: 260, width: 160, height: 44, text: '停止 Stop', tapVar: 'GVL_HMI.CmdStop', fill: '#FFF0EF', frame: '#FF3B30', fontColor: '#D70015', fontSize: 14 },
        ],
      };
      return textResponse('原生 Visu 模板（JSON）：\n' + JSON.stringify(template, null, 2) + '\n\n生成/导入请使用 visu_sync_pages（参数 pages 传页面对象数组，designTheme=apple-light）。');
    }
  );

  addTool(
    'wait',
    '暂停指定秒数（1..60），可配合 batch 步骤让仿真定时器经历真实时间。对应 @codesys/mcp-toolkit 的 wait。',
    { seconds: z.number().min(1).max(60).describe('等待秒数 1..60。') },
    async (args: { seconds: number }) => {
      await new Promise((r) => setTimeout(r, Math.round(args.seconds * 1000)));
      return textResponse(`已等待 ${args.seconds} 秒。`);
    }
  );
}
