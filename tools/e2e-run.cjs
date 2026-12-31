/**
 * 真机端到端脚本（需要管理员权限，因为 MetaFacture.exe 需要提升的令牌）：
 *
 *   node tools/e2e-run.cjs [workspaceDir] [projectFileName]
 *
 * 以 stdio 方式启动 dist/bin.js，走一遍完整流程：
 *   状态 → 启动/接管 MetaFacture → 新建工程 → 建 DUT/GVL/POU（带 ST 代码）→ 回读代码
 *   → 编译 → 读编译消息 → 看工程结构 → 保存 → 关闭 MetaFacture
 * 每一步的请求/响应都写到 <workspaceDir>/e2e-report.log；服务端 stderr 写到 e2e-server-stderr.log。
 * 不会覆盖已存在的工程文件（若已存在会直接失败并在报告里写明）。
 */
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

const projectRoot = path.join(__dirname, '..');
const workspace = path.resolve(process.argv[2] || 'C:\\新建文件夹\\mf_test_ws');
const projectName = process.argv[3] || 'E2E_Demo.project';
const reportPath = path.join(workspace, 'e2e-report.log');
const stderrPath = path.join(workspace, 'e2e-server-stderr.log');

fs.mkdirSync(workspace, { recursive: true });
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
let stderrBuf = '';
child.stderr.on('data', (d) => {
  stderrBuf += d.toString();
  fs.appendFileSync(stderrPath, d);
});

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
  const maxLen = opts.maxLen ?? 2500;
  const shown = text.length > maxLen ? text.slice(0, maxLen) + `\n...（已截断，共 ${text.length} 字符）` : text;
  log(`\n===== [${isError ? 'ERR' : 'OK'}] ${name}（${elapsed}s） =====`);
  if (Object.keys(args).length > 0) log('参数: ' + JSON.stringify(args));
  log(shown);
  return { isError, text };
}

const P = projectName;

(async () => {
  log(`e2e 开始 ${new Date().toISOString()}  workspace=${workspace}  project=${P}  elevated=${process.env.USERNAME}`);
  try {
    const init = await request(
      'initialize',
      { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'e2e-run', version: '1.0.0' } },
      15_000
    );
    if (init.error) throw new Error('initialize 失败: ' + JSON.stringify(init.error));
    log(`initialize OK: ${init.result.serverInfo.name} ${init.result.serverInfo.version}`);
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');

    await callTool('get_metafacture_status', {});

    const launch = await callTool('launch_metafacture', {}, 300_000);
    if (launch.isError) {
      log('\n启动失败，后续步骤跳过。');
    } else {
      await callTool('create_project', { projectFilePath: P }, 240_000, { maxLen: 4000 });

      await callTool('create_dut', {
        projectFilePath: P,
        name: 'ST_Demo',
        dutType: 'Structure',
        parentPath: 'Application',
        declarationCode: [
          'TYPE ST_Demo :',
          'STRUCT',
          '    rValue : REAL; // 当前值',
          '    bDone : BOOL; // 完成标志',
          'END_STRUCT',
          'END_TYPE',
          '',
        ].join('\n'),
      });

      await callTool('create_gvl', {
        projectFilePath: P,
        name: 'GVL_Test',
        parentPath: 'Application',
        declarationCode: ['VAR_GLOBAL', '    bRun : BOOL; // 运行命令', '    iCount : INT; // 计数', 'END_VAR', ''].join('\n'),
      });

      await callTool('create_pou', {
        projectFilePath: P,
        name: 'PRG_Test',
        type: 'Program',
        language: 'ST',
        parentPath: 'Application',
        declarationCode: ['PROGRAM PRG_Test', 'VAR', '    stDemo : ST_Demo; // 演示结构体', 'END_VAR', ''].join('\n'),
        implementationCode: [
          'stDemo.rValue := 1.5;',
          'IF GVL_Test.bRun THEN',
          '    GVL_Test.iCount := GVL_Test.iCount + 1;',
          'END_IF',
          'stDemo.bDone := GVL_Test.iCount >= 10;',
          '',
        ].join('\n'),
      });

      await callTool('get_pou_code', { projectFilePath: P, pouPath: 'Application/PRG_Test' });
      await callTool('compile_project', { projectFilePath: P }, 360_000, { maxLen: 4000 });
      await callTool('get_compile_messages', { projectFilePath: P }, 120_000, { maxLen: 3000 });
      await callTool('get_project_structure', { projectFilePath: P }, 120_000, { maxLen: 6000 });
      await callTool('list_applications', { projectFilePath: P }, 120_000, { maxLen: 2000 });
      await callTool('get_project_info', { projectFilePath: P }, 120_000, { maxLen: 2000 });
      await callTool('list_tasks', { projectFilePath: P }, 120_000, { maxLen: 2000 });
      await callTool('list_libraries', { projectFilePath: P }, 120_000, { maxLen: 2000 });
      await callTool('save_project', { projectFilePath: P }, 120_000);
      await callTool('shutdown_metafacture', { unsavedChanges: 'save' }, 60_000);
    }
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