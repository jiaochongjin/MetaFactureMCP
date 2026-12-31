/**
 * 契约测试（静态）：server.ts 里每个工具调用的脚本模板，如果模板内部调用了 helper 函数
 * （ensure_project_open / select_application / find_object_by_path / ensure_online_connection 等），
 * 那么该工具必须把这些 helper（或有自动注入机制的 register_device_credentials）传进去。
 *
 * 背景：这类缺失只在真机执行到该工具时才暴露为
 *   NameError: name 'ensure_project_open' is not defined
 * 单测用 mock watcher 不会执行 Python，因此用静态检查兜底。
 */
import { describe, it, expect } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';

const ROOT = path.join(__dirname, '..');
const SCRIPTS_DIR = path.join(ROOT, 'src', 'scripts');

const HELPER_FILES = [
  'ensure_project_open',
  'select_application',
  'find_object_by_path',
  'ensure_online_connection',
  'register_device_credentials',
  'st_identifiers',
  'find_device_object',
];

function helperSymbols(): Record<string, string[]> {
  const map: Record<string, string[]> = {};
  for (const h of HELPER_FILES) {
    const file = path.join(SCRIPTS_DIR, `${h}.py`);
    if (!fs.existsSync(file)) continue;
    const text = fs.readFileSync(file, 'utf-8');
    map[h] = [...text.matchAll(/^def ([A-Za-z_]\w*)\s*\(/gm)].map((m) => m[1]);
  }
  return map;
}

/** 去掉 Python 字符串字面量与注释，避免把文本里出现的函数名误判为调用。 */
function stripPythonNoise(raw: string): string {
  return raw
    .split('\n')
    .map((l) => l.replace(/#.*$/, ''))
    .join('\n')
    .replace(/"""[\s\S]*?"""/g, '""')
    .replace(/'''[\s\S]*?'''/g, "''")
    .replace(/'(?:[^'\\]|\\.)*'/g, "''")
    .replace(/"(?:[^"\\]|\\.)*"/g, '""');
}

const SOURCE_FILES = ['src/server.ts', 'src/upstream-tools.ts'];

function findViolations(): string[] {
  const syms = helperSymbols();
  const violations: string[] = [];

  for (const rel of SOURCE_FILES) {
    const src = fs.readFileSync(path.join(ROOT, rel), 'utf-8');

    // 工具块里以数组字面量声明的常量（如 ONLINE_HELPERS），供工具块引用
    const constArrays: Record<string, string[]> = {};
    for (const m of src.matchAll(/const (\w+)[^=\n]*=\s*(\[[^\]]*\])\s*;/g)) {
      constArrays[m[1]] = [...m[2].matchAll(/'([^']+)'/g)].map((x) => x[1]);
    }

    const starts = [...src.matchAll(/^  addTool\(/gm)].map((m) => m.index as number);
    for (let i = 0; i < starts.length; i++) {
      const block = src.slice(starts[i], i + 1 < starts.length ? starts[i + 1] : src.length);
      const nm = block.match(/addTool\(\s*'([a-z0-9_]+)'/);
      if (!nm) continue;
      const tool = nm[1];
      const scripts = [
        ...block.matchAll(/(?:prepareScriptWithHelpers|prepareScript|runProjectScript)\(\s*'([a-z0-9_]+)'/g),
      ].map((m) => m[1]);
      if (scripts.length === 0) continue;

      const provided = new Set<string>();
      for (const arr of block.matchAll(/\[([^\[\]]*)\]/g)) {
        for (const q of arr[1].matchAll(/'([^']+)'/g)) provided.add(q[1]);
      }
      for (const [k, v] of Object.entries(constArrays)) {
        if (new RegExp(`\\b${k}\\b`).test(block)) v.forEach((x) => provided.add(x));
      }
      // prepareScriptWithHelpers 对在线工具会自动注入设备凭据 helper
      if (provided.has('ensure_online_connection')) provided.add('register_device_credentials');

      for (const s of new Set(scripts)) {
        const tpl = path.join(SCRIPTS_DIR, `${s}.py`);
        if (!fs.existsSync(tpl)) {
          violations.push(`${tool}: 模板 ${s}.py 不存在`);
          continue;
        }
        const code = stripPythonNoise(fs.readFileSync(tpl, 'utf-8'));
        const needed = new Set<string>();
        for (const [h, fns] of Object.entries(syms)) {
          if (h === s) continue;
          for (const fn of fns) {
            if (new RegExp(`(?<![\\w.])${fn}\\s*\\(`).test(code)) needed.add(h);
          }
        }
        const missing = [...needed].filter((h) => !provided.has(h));
        if (missing.length > 0) {
          violations.push(`${tool} -> ${s}.py 需要 [${missing.join(', ')}]，实际传入 [${[...provided].join(', ')}]`);
        }
      }
    }
  }
  return violations;
}

describe('脚本模板与 helper 传参契约', () => {
  it('每个工具调用的模板所需 helper 都已传入（防止 NameError）', () => {
    expect(findViolations()).toEqual([]);
  });

  it('至少扫描到 40 个调用了脚本模板的工具（防止解析失效导致空跑）', () => {
    let count = 0;
    for (const rel of SOURCE_FILES) {
      const src = fs.readFileSync(path.join(ROOT, rel), 'utf-8');
      const starts = [...src.matchAll(/^  addTool\(/gm)].map((m) => m.index as number);
      for (let i = 0; i < starts.length; i++) {
        const block = src.slice(starts[i], i + 1 < starts.length ? starts[i + 1] : src.length);
        if (/(?:prepareScriptWithHelpers|prepareScript|runProjectScript)\(\s*'([a-z0-9_]+)'/.test(block)) count++;
      }
    }
    expect(count).toBeGreaterThanOrEqual(40);
  });
});