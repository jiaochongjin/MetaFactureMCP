/**
 * 真机端到端脚本（需要管理员权限）：验证从上游 Codesys-MCP-Master 移植过来的工具。
 *
 *   node tools/e2e-upstream-tools.cjs [workspaceDir] [projectFileName]
 *
 * 步骤：状态 → 启动 MetaFacture → 新建工程 → 建 POU → 编译器版本 → 设置工程信息
 *   → 读工程信息 → 按行读代码 → 按行改代码 → 回读代码 → 读构建属性
 *   → application_build(rebuild) → 读编译消息 → check_online_change → get_plc_settings
 *   → list_project_users → save_project_archive → export_native → 保存 → 关闭 MetaFacture。
 * 报告写到 <workspaceDir>/e2e-upstream-report.log，服务端 stderr 写到 e2e-upstream-stderr.log。
 */
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

const projectRoot = path.join(__dirname, '..');
const workspace = path.resolve(process.argv[2] || 'C:\\新建文件夹\\mf_test_ws');
const projectName = process.argv[3] || 'E2E_Upstream.project';
const reportPath = path.join(workspace, 'e2e-upstream-report.log');
const stderrPath = path.join(workspace, 'e2e-upstream-stderr.log');

fs.mkdirSync(workspace, { recursive: true });
for (const f of fs.readdirSync(workspace)) {
  if (f.startsWith('E2E_Upstream')) fs.rmSync(path.join(workspace, f), { force: true, recursive: true });
}
fs.writeFileSync(reportPath, '');
fs.writeFileSync(stderrPath, '');

function log(line) {
  fs.appendFileSync(reportPath, line + '\n');
}

const child = spawn(
  process.execPath,
  [path.join(projectRoot, 'dist', 'bin.js'), '--workspace', workspace, '--timeout', '240'],
  { stdio: ['pipe', 'pipe', 'pipe'], cwd: projectRoot }
);
child.stderr.on('data', (d) => fs.appendFileSync(stderrPath, d));

const pending = new Map();
let buf = '';
let nextId = 1;
child.stdout.on('data', (d) => {
  buf += d.toString();
  let idx;
  while ((idx = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, idx).trim();
    buf = buf.slice(idx + 1);
    if (!line) continue;
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      continue;
    }
    if (msg.id !== undefined && pending.has(msg.id)) {
      pending.get(msg.id)(msg);
      pending.delete(msg.id);
    }
  }
});

function request(method, params, timeoutMs) {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error(`超时 ${Math.round(timeoutMs / 1000)}s: ${method}`));
    }, timeoutMs);
    pending.set(id, (msg) => {
      clearTimeout(timer);
      resolve(msg);
    });
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  });
}

const results = [];
let hasError = false;

async function callTool(name, args, timeoutMs = 180_000, opts = {}) {
  const started = Date.now();
  let isError = false;
  let text = '';
  try {
    const resp = await request('tools/call', { name, arguments: args }, timeoutMs);
    if (resp.error) {
      isError = true;
      text = `RPC 错误: ${JSON.stringify(resp.error)}`;
    } else {
      isError = !!resp.result.isError;
      text = (resp.result.content || []).map((c) => c.text || '').join('\n');
    }
  } catch (e) {
    isError = true;
    text = String(e.message || e);
  }
  const elapsed = ((Date.now() - started) / 1000).toFixed(1);
  results.push({ name, isError, elapsed, text });
  if (isError) hasError = true;
  const maxLen = opts.maxLen ?? 1800;
  const shown = text.length > maxLen ? text.slice(0, maxLen) + `\n...（已截断，共 ${text.length} 字符）` : text;
  log(`\n===== [${isError ? 'ERR' : 'OK'}] ${name}（${elapsed}s） =====`);
  if (Object.keys(args).length > 0) log('参数: ' + JSON.stringify(args));
  log(shown);
  return { isError, text };
}

const P = projectName;
const archivePath = path.join(workspace, 'E2E_Upstream.projectarchive');
const exportPath = path.join(workspace, 'PRG_TextTest.export');

(async () => {
  log(`e2e(upstream tools) 开始 ${new Date().toISOString()} workspace=${workspace} project=${P}`);
  try {
    const init = await request(
      'initialize',
      { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'e2e-upstream-tools', version: '1.0.0' } },
      15_000
    );
    if (init.error) throw new Error('initialize 失败: ' + JSON.stringify(init.error));
    log(`initialize OK: ${init.result.serverInfo.name} ${init.result.serverInfo.version}`);
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');

    await callTool('launch_metafacture', {}, 300_000);
    await callTool('create_project', { projectFilePath: P }, 240_000, { maxLen: 600 });

    await callTool('create_pou', {
      projectFilePath: P,
      name: 'PRG_TextTest',
      type: 'Program',
      language: 'ST',
      parentPath: 'Application',
      declarationCode: ['PROGRAM PRG_TextTest', 'VAR', '    iCount : INT; // 计数', 'END_VAR', ''].join('\n'),
      implementationCode: ['iCount := 1;', 'iCount := iCount + 1;', ''].join('\n'),
    });

    await callTool('get_compiler_version', { projectFilePath: P });
    await callTool('set_project_info', {
      projectFilePath: P,
      company: 'SINSEGYE-Test',
      title: 'E2E Upstream Tools',
      version: '1.2.3.4',
      author: 'e2e',
      description: 'ported tools e2e',
    });
    await callTool('get_project_info', { projectFilePath: P }, 120_000, { maxLen: 1200 });
    await callTool('get_text_lines', { projectFilePath: P, objectPath: 'Application/PRG_TextTest', part: 'implementation' });
    await callTool('edit_text_lines', {
      projectFilePath: P,
      objectPath: 'Application/PRG_TextTest',
      part: 'implementation',
      operations: [{ op: 'replace', line: 1, count: 1, text: 'iCount := 10;', expect: 'iCount := 1;' }],
    });
    await callTool('get_pou_code', { projectFilePath: P, pouPath: 'Application/PRG_TextTest' });
    await callTool('get_build_properties', { projectFilePath: P, objectPath: 'Application/PRG_TextTest' });
    await callTool('application_build', { projectFilePath: P, action: 'rebuild' }, 300_000, { maxLen: 2500 });
    await callTool('get_compile_messages', { projectFilePath: P }, 120_000, { maxLen: 2000 });
    await callTool('check_online_change', { projectFilePath: P });
    await callTool('get_plc_settings', { projectFilePath: P });
    await callTool('list_project_users', { projectFilePath: P });
    await callTool('save_project_archive', { projectFilePath: P, archivePath, comment: 'e2e archive' }, 180_000);
    await callTool('export_native', {
      projectFilePath: P,
      destination: exportPath,
      objectPath: 'Application/PRG_TextTest',
      recursive: true,
    });
    await callTool('save_project', { projectFilePath: P }, 120_000);
    await callTool('shutdown_metafacture', { unsavedChanges: 'save' }, 60_000);
  } catch (e) {
    hasError = true;
    log('\n异常: ' + (e.stack || e.message || String(e)));
  } finally {
    const failed = results.filter((r) => r.isError).map((r) => r.name);
    log('\n========== 汇总 ==========');
    log(`步骤数: ${results.length}，失败: ${failed.length}${failed.length ? '（' + failed.join(', ') + '）' : ''}`);
    for (const r of results) log(`  ${r.isError ? 'ERR' : 'OK '} ${r.name} (${r.elapsed}s)`);
    log(`e2e 结束 ${new Date().toISOString()}`);
    try {
      child.stdin.end();
    } catch {
      /* ignore */
    }
    setTimeout(() => {
      try {
        child.kill();
      } catch {
        /* ignore */
      }
      process.exit(hasError ? 1 : 0);
    }, 1000);
  }
})();