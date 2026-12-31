const fs = require('fs');
const path = require('path');
const ts = require('typescript');
// 上游源码需先下载解压到本地，可用环境变量 UPSTREAM_SERVER 指定 server.ts 路径。
const up = process.env.UPSTREAM_SERVER || 'C:/新建文件夹/_upstream/src_upstream/Codesys-MCP-Master-main/src/server.ts';
const src = fs.readFileSync(up, 'utf-8');
const sf = ts.createSourceFile('up.ts', src, ts.ScriptTarget.ES2022, true, ts.ScriptKind.TS);

const DEFAULT_EXCLUDE = [
  'launch_codesys_with_project',
  'get_user_selection',
  'bump_project_version',
  'release_project_version',
  'mirror_export',
  'read_running_version_ssh',
  'restart_runtime_ssh',
];
const excluded = new Set([...DEFAULT_EXCLUDE, ...JSON.parse(process.env.MF_EXCLUDE || '[]')]);
const ourServer = fs.readFileSync(path.join(__dirname, '../../src/server.ts'), 'utf-8');
const oursNames = new Set([...ourServer.matchAll(/addTool\(\s*\n?\s*'([a-z0-9_]+)'/g)].map((m) => m[1]));
const alias = new Set(['get_codesys_status', 'launch_codesys', 'shutdown_codesys', 'attach_codesys', 'list_project_libraries']);

// ── 1) 工具块：AST 里找所有 s.tool(...) 调用 ──────────────────────────────
const blocks = [];
const foundNames = [];
function visit(node) {
  if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) &&
      node.expression.expression.getText(sf) === 's' && node.expression.name.text === 'tool') {
    const a0 = node.arguments[0];
    if (a0 && ts.isStringLiteral(a0)) {
      const name = a0.text;
      foundNames.push(name);
      if (!oursNames.has(name) && !alias.has(name) && !excluded.has(name)) {
        const text = node.getText(sf).replace(/^s\.tool\(/, 'addTool(').replace(/^/gm, '  ');
        blocks.push(text);
      }
    }
  }
  ts.forEachChild(node, visit);
}
visit(sf);

// ── 2) helper 声明：按名字找 VariableStatement / FunctionDeclaration ──────
const helperNames = [
  'plcSettingsParams',
  'buildPropParams',
  'devDescParams',
  'libRefParams',
  'createIecObject',
  'CONTENT_FEATURE_FLAG_VALUES',
  'combineContentFeatureFlags',
];
const funcParts = [
  "  const ONLINE_HELPERS = ['ensure_project_open', 'select_application', 'ensure_online_connection'];\n  const DEVICE_HELPERS = ['ensure_project_open', 'find_object_by_path', 'find_device_object'];",
  "  const SYMCONF_HELPERS = ['ensure_project_open', 'select_application', 'find_symbol_config_object'];",
  "  const TEXT_PART = z.enum(['declaration', 'implementation']);\n  const PLC_SETTINGS_HELPERS = ['ensure_project_open', 'find_object_by_path', 'find_device_object'];",
];
const helperFound = new Set();
function collectHelper(node) {
  if (ts.isVariableStatement(node)) {
    for (const d of node.declarationList.declarations) {
      if (ts.isIdentifier(d.name) && helperNames.includes(d.name.text)) {
        helperFound.add(d.name.text);
        funcParts.push(node.getText(sf).replace(/^/gm, '  ').replace(/\s+$/, ''));
      }
    }
  } else if (ts.isFunctionDeclaration(node) && node.name && helperNames.includes(node.name.text)) {
    helperFound.add(node.name.text);
    funcParts.push(node.getText(sf).replace(/^/gm, '  ').replace(/\s+$/, ''));
  }
  ts.forEachChild(node, collectHelper);
}
collectHelper(sf);
for (const n of helperNames) if (!helperFound.has(n)) throw new Error('helper not found: ' + n);

// 保留字常量与检查函数：从 RESERVED_IEC_IDENTIFIERS 到 findReservedIecIdentifiersInOps 结束
let modStart = -1, modEnd = -1;
sf.statements.forEach((st, i) => {
  const t = st.getText(sf);
  if (t.startsWith('const RESERVED_IEC_IDENTIFIERS')) modStart = i;
  if (t.startsWith('export function findReservedIecIdentifiersInOps')) modEnd = i;
});
if (modStart < 0 || modEnd < 0) throw new Error('reserved helpers not found');
const moduleHelpers = sf.statements.slice(modStart, modEnd + 1).map((s) => s.getText(sf)).join('\n\n');

const funcHelpers = funcParts.join('\n\n');
let header = fs.readFileSync(path.join(__dirname, 'compat-header.ts'), 'utf-8');
header = header.replace('/*__MODULE_HELPERS__*/', () => moduleHelpers);
header = header.replace('/*__FUNC_HELPERS__*/', () => funcHelpers);
const out = header.replace('/*__BLOCKS__*/', () => blocks.join('\n\n'));
fs.writeFileSync(path.join(__dirname, '../../src/upstream-tools.ts'), out, 'utf-8');
console.log('upstream tools seen:', foundNames.length, 'generated:', blocks.length, 'excluded:', [...excluded].join(','));
console.log('not generated (existing/alias):', foundNames.filter((n) => oursNames.has(n) || alias.has(n)).join(','));