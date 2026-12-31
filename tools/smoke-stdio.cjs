/**
 * stdio 冒烟脚本（不依赖管理员权限、不启动 MetaFacture）：
 *   node tools/smoke-stdio.cjs
 * 启动 dist/bin.js（--no-auto-launch），完成 MCP 握手 → tools/list → get_metafacture_status，
 * 验证服务端能正常起进程、列出全部工具并返回状态。
 */
const { spawn } = require('child_process');
const path = require('path');

const bin = path.join(__dirname, '..', 'dist', 'bin.js');
const child = spawn(process.execPath, [bin, '--no-auto-launch'], {
  stdio: ['pipe', 'pipe', 'pipe'],
});
let stderr = '';
child.stderr.on('data', (d) => (stderr += d.toString()));

const pending = new Map();
let buf = '';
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

let nextId = 1;
function request(method, params) {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`超时: ${method}`)), 15000);
    pending.set(id, (msg) => {
      clearTimeout(timer);
      resolve(msg);
    });
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  });
}

(async () => {
  const init = await request('initialize', {
    protocolVersion: '2024-11-05',
    capabilities: {},
    clientInfo: { name: 'smoke', version: '0.0.0' },
  });
  if (init.error) throw new Error('initialize 失败: ' + JSON.stringify(init.error));
  console.log('initialize: OK，', init.result.serverInfo.name, init.result.serverInfo.version);
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');

  const tools = await request('tools/list', {});
  if (tools.error) throw new Error('tools/list 失败: ' + JSON.stringify(tools.error));
  const names = tools.result.tools.map((t) => t.name);
  console.log(`tools/list: OK，共 ${names.length} 个工具`);
  console.log('  ' + names.join(', '));

  const status = await request('tools/call', { name: 'get_metafacture_status', arguments: {} });
  if (status.error) throw new Error('get_metafacture_status 失败: ' + JSON.stringify(status.error));
  const text = status.result.content.map((c) => c.text).join('\n');
  console.log('get_metafacture_status: ' + (status.result.isError ? 'isError' : 'OK'));
  console.log(text.split('\n').map((l) => '  ' + l).join('\n'));

  const res = await request('resources/list', {});
  if (res.result) console.log('resources/list: ' + res.result.resources.map((r) => r.uri).join(', '));

  child.kill();
  setTimeout(() => process.exit(0), 200);
})().catch((e) => {
  console.error('冒烟失败:', e.message);
  if (stderr) console.error('--- stderr ---\n' + stderr);
  child.kill();
  process.exit(1);
});