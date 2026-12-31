#!/usr/bin/env node
/**
 * MetaFacture MCP 便携版直接调用器（供豆包 / 任意支持命令行的 Agent 使用）。
 *
 *   MetaFactureMCP.cmd status
 *   MetaFactureMCP.cmd launch [工程路径.mtproj|.approj]
 *   MetaFactureMCP.cmd attach [waitSeconds]
 *   MetaFactureMCP.cmd list-tools [关键词]
 *   MetaFactureMCP.cmd call <toolName> [jsonArgs 或 @args.json] [timeoutSec]
 *   MetaFactureMCP.cmd shutdown [save|discard|keep-open]
 *   MetaFactureMCP.cmd version
 *   MetaFactureMCP.cmd doctor
 *   MetaFactureMCP.cmd daemon status|stop
 *
 * 速度优化（v1.0.3.0）：
 * - 默认启动一个常驻后台守护进程（Windows 命名管道），内部只初始化一次 MCP Server；
 *   后续每条命令只做一次管道往返，省去每次启动 Node + MCP 初始化 + 会话接管的 0.8~1.1 秒开销。
 * - 守护进程按 版本 + workspace 哈希 区分；30 分钟无调用自动退出；`daemon stop` 可手动停止。
 * - 守护进程不可用时自动回退到旧的一次性 stdio MCP 调用方式。
 */
'use strict';

const { spawn, spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const net = require('net');
const os = require('os');
const crypto = require('crypto');

const ROOT = __dirname;
const SERVER = path.join(ROOT, 'dist', 'bin.js');
const DEFAULT_TIMEOUT = Number(process.env.MF_TIMEOUT || 300);
const WORKSPACE = path.resolve(process.env.METAFACTURE_WORKSPACE || path.join(ROOT, 'workspace'));
const PKG_VERSION = (() => {
  try {
    return String(require('./package.json').version || '0.0.0.0');
  } catch {
    return '0.0.0.0';
  }
})();
const IDLE_MS = Number(process.env.MF_DAEMON_IDLE_MS || 30 * 60 * 1000);
const DAEMON_TIMEOUT_SEC = Number(process.env.MF_DAEMON_TIMEOUT || 600);
const DAEMON_LOG = path.join(os.tmpdir(), 'metafacture-mcp-daemon.log');

function logDaemon(msg) {
  try {
    fs.appendFileSync(DAEMON_LOG, `[${new Date().toISOString()}] ${msg}\n`, 'utf8');
  } catch {
    // 忽略日志失败
  }
}

function pipeName() {
  const user = process.env.USERNAME || process.env.USER || 'user';
  const hash = crypto
    .createHash('sha1')
    .update(`${PKG_VERSION}|${WORKSPACE.toLowerCase()}|${user.toLowerCase()}`)
    .digest('hex')
    .slice(0, 12);
  return process.platform === 'win32'
    ? `\\\\.\\pipe\\metafacture-mcp-${PKG_VERSION}-${hash}`
    : path.join(os.tmpdir(), `metafacture-mcp-${PKG_VERSION}-${hash}.sock`);
}

function printHelp() {
  const lines = [
    'MetaFacture MCP 直接调用器（常驻守护进程加速版）',
    '',
    '用法：MetaFactureMCP.cmd <命令> [参数]',
    '',
    '  status                         查看 MetaFacture MCP 当前状态（未就绪时先 launch）',
    '  launch [工程路径]              启动/接管 MetaFacture（工程可选，支持 .approj / .mtproj）',
    '  attach [waitSeconds]           接管已手动以管理员身份打开的 MetaFacture',
    '  list-tools [关键词]            列出 MCP 工具（可按名称/描述过滤）',
    '  call <tool> [jsonArgs|@file] [timeoutSec]   调用任意 MCP 工具',
    '  shutdown [ask|save|discard|keep-open]       关闭由本工具管理的 MetaFacture',
    '  version                        查看版本号、发布日期、更新记录',
    '  doctor                         环境自检：版本 + MetaFacture 检测 + 当前会话状态',
    '  daemon status|stop             查看/停止后台加速守护进程（30 分钟无调用自动退出）',
    '',
    '示例：',
    '  MetaFactureMCP.cmd status',
    '  MetaFactureMCP.cmd launch "D:\\work\\Demo.approj"',
    '  MetaFactureMCP.cmd list-tools visu',
    '  MetaFactureMCP.cmd call get_project_structure @C:\\Temp\\args.json 120',
    '  (参数较长或含引号时，请把 JSON 写入 UTF-8 文件后用 @绝对路径 传入)',
  ];
  console.log(lines.join('\n'));
}

function parseToolArgs(raw) {
  if (!raw) return {};
  const text = raw.startsWith('@') ? fs.readFileSync(raw.slice(1), 'utf8').replace(/^\uFEFF/, '') : raw;
  return JSON.parse(text);
}

// ─────────────────────────────────────────────────────────────────────────────
// 守护进程（__daemon）：保持一个 MCP Server 子进程常驻，命名管道转发请求
// ─────────────────────────────────────────────────────────────────────────────
function daemonMain() {
  const PIPE = pipeName();
  let child = null;
  let childReady = null;
  let nextId = 1;
  const pending = new Map();
  let idleTimer = null;
  let inFlight = 0;

  function touchIdle() {
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      logDaemon('idle timeout, exiting');
      try { if (child) child.kill(); } catch {}
      process.exit(0);
    }, IDLE_MS);
    idleTimer.unref();
  }

  function killChild() {
    try { if (child) child.kill(); } catch {}
    child = null;
    childReady = null;
    for (const p of pending.values()) {
      clearTimeout(p.timer);
      p.reject(new Error('MCP server 已退出'));
    }
    pending.clear();
  }

  function ensureChild() {
    if (child && childReady) return childReady;
    const proc = spawn(
      process.execPath,
      [SERVER, '--workspace', WORKSPACE, '--timeout', String(DAEMON_TIMEOUT_SEC)],
      { cwd: ROOT, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true }
    );
    child = proc;
    let buf = '';
    proc.stdout.on('data', (d) => {
      buf += d.toString();
      let idx;
      while ((idx = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, idx).trim();
        buf = buf.slice(idx + 1);
        if (!line) continue;
        let msg;
        try { msg = JSON.parse(line); } catch { continue; }
        if (msg.id !== undefined && pending.has(msg.id)) {
          const p = pending.get(msg.id);
          pending.delete(msg.id);
          clearTimeout(p.timer);
          p.resolve(msg);
        }
      }
    });
    proc.stderr.on('data', (d) => logDaemon(`server stderr: ${d.toString().trim()}`));
    proc.on('exit', (code) => {
      logDaemon(`server exited code=${code}`);
      if (child === proc) killChild();
    });
    const request = (method, params, timeoutMs) => {
      const id = nextId++;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(new Error(`MCP 请求超时（${Math.round(timeoutMs / 1000)}s）：${method}`));
        }, timeoutMs);
        pending.set(id, { resolve, reject, timer });
        try {
          proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
        } catch (err) {
          clearTimeout(timer);
          pending.delete(id);
          reject(err);
        }
      });
    };
    childReady = (async () => {
      const init = await request(
        'initialize',
        { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'metafacture-mcp-daemon', version: PKG_VERSION } },
        30_000
      );
      if (init.error) throw new Error('initialize 失败: ' + JSON.stringify(init.error));
      proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
    })().catch((err) => {
      killChild();
      throw err;
    });
    return childReady;
  }

  async function handle(req) {
    if (req.cmd === 'ping') return { ok: true, result: { version: PKG_VERSION, pid: process.pid } };
    if (req.cmd === 'stop') {
      setImmediate(() => {
        try { if (child) child.kill(); } catch {}
        process.exit(0);
      });
      return { ok: true, result: { stopped: true } };
    }
    try {
      await ensureChild();
    } catch (err) {
      return { ok: false, error: err && err.message ? err.message : String(err) };
    }
    const timeoutMs = Math.max(1000, Number(req.timeoutMs) || DEFAULT_TIMEOUT * 1000);
    try {
      const resp = await pendingRequest(req.method, req.params, timeoutMs);
      if (resp.error) return { ok: false, error: 'RPC_ERROR: ' + JSON.stringify(resp.error) };
      return { ok: true, result: resp.result };
    } catch (err) {
      return { ok: false, error: err && err.message ? err.message : String(err) };
    }
  }

  function pendingRequest(method, params, timeoutMs) {
    // 复用 ensureChild 建立时的 pending 通道：直接写 stdin 并等待对应 id
    const id = nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`MCP 请求超时（${Math.round(timeoutMs / 1000)}s）：${method}`));
      }, timeoutMs);
      pending.set(id, { resolve, reject, timer });
      try {
        child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
      } catch (err) {
        clearTimeout(timer);
        pending.delete(id);
        reject(err);
      }
    });
  }

  const srv = net.createServer((sock) => {
    touchIdle();
    sock.setEncoding('utf8');
    let buf = '';
    let handled = false;
    sock.on('data', (chunk) => {
      if (handled) return;
      buf += chunk;
      const idx = buf.indexOf('\n');
      if (idx < 0) return;
      handled = true;
      const line = buf.slice(0, idx).trim();
      buf = '';
      let req;
      try {
        req = JSON.parse(line);
      } catch (err) {
        sock.end(JSON.stringify({ ok: false, error: 'invalid request JSON: ' + err.message }) + '\n');
        return;
      }
      // 多线程/多客户端并发：不做全局串行排队；MCP Server 自身的 IPC 互斥锁保证
      // 写向 MetaFacture 的脚本命令按顺序执行，其余解析/离线计算可并行完成。
      inFlight++;
      touchIdle();
      handle(req)
        .then((res) => {
          try { sock.end(JSON.stringify(res) + '\n'); } catch {}
        })
        .catch((err) => {
          try { sock.end(JSON.stringify({ ok: false, error: err && err.message ? err.message : String(err) }) + '\n'); } catch {}
        })
        .finally(() => {
          inFlight--;
          touchIdle();
        });
    });
    sock.on('error', () => {});
  });
  srv.on('error', (err) => {
    // 另一个 CLI 并发启动了同名 daemon：直接退出即可
    logDaemon('daemon listen error: ' + (err && err.message));
    process.exit(0);
  });
  srv.listen(PIPE, () => {
    logDaemon(`daemon listening ${PIPE} (node ${process.version}, workspace ${WORKSPACE})`);
    touchIdle();
  });
}

function daemonRequest(req, connectTimeoutMs = 8000) {
  return new Promise((resolve, reject) => {
    const sock = net.connect(pipeName());
    let done = false;
    const finish = (err, val) => {
      if (done) return;
      done = true;
      try { sock.destroy(); } catch {}
      if (err) reject(err);
      else resolve(val);
    };
    sock.setTimeout(connectTimeoutMs);
    sock.on('connect', () => {
      sock.setTimeout(0);
      sock.setEncoding('utf8');
      let buf = '';
      sock.on('data', (chunk) => {
        buf += chunk;
        const idx = buf.indexOf('\n');
        if (idx >= 0) {
          try {
            finish(null, JSON.parse(buf.slice(0, idx)));
          } catch (err) {
            finish(new Error('daemon 响应解析失败: ' + err.message));
          }
        }
      });
      sock.write(JSON.stringify(req) + '\n');
    });
    sock.on('timeout', () => finish(new Error('连接守护进程超时')));
    sock.on('error', (err) => finish(err));
    sock.on('close', () => finish(new Error('守护进程连接已关闭')));
  });
}

function startDaemon() {
  try {
    const d = spawn(process.execPath, [__filename, '__daemon'], {
      cwd: ROOT,
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
      env: process.env,
    });
    d.unref();
  } catch (err) {
    logDaemon('spawn daemon failed: ' + (err && err.message));
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function daemonEnsureRunning() {
  try {
    const pong = await daemonRequest({ cmd: 'ping' }, 400);
    if (pong && pong.ok) return true;
  } catch {
    // 未运行
  }
  startDaemon();
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    await sleep(60);
    try {
      const pong = await daemonRequest({ cmd: 'ping' }, 500);
      if (pong && pong.ok) return true;
    } catch {
      // 继续等 daemon 启动
    }
  }
  return false;
}

async function daemonCall(method, params, timeoutMs) {
  const ok = await daemonEnsureRunning();
  if (!ok) throw new Error('守护进程启动失败');
  const res = await daemonRequest({ cmd: 'mcp', method, params, timeoutMs }, 10_000);
  if (!res.ok) throw new Error(res.error || 'daemon 调用失败');
  return res.result;
}

// ─────────────────────────────────────────────────────────────────────────────
// 旧的一次性 stdio MCP 调用（守护进程不可用时的回退路径）
// ─────────────────────────────────────────────────────────────────────────────
function runMcp(requestFn, timeoutMs, { quiet = true } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [SERVER, '--workspace', WORKSPACE, '--timeout', String(Math.max(1, Math.round(timeoutMs / 1000)))],
      { stdio: ['pipe', 'pipe', 'pipe'], cwd: ROOT, windowsHide: true }
    );
    let stderrBuf = '';
    child.stderr.on('data', (d) => { stderrBuf += d.toString(); });
    const pending = new Map();
    let buf = '';
    let nextId = 1;
    let finished = false;
    child.stdout.on('data', (d) => {
      buf += d.toString();
      let idx;
      while ((idx = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, idx).trim();
        buf = buf.slice(idx + 1);
        if (!line) continue;
        let msg;
        try { msg = JSON.parse(line); } catch { continue; }
        if (msg.id !== undefined && pending.has(msg.id)) {
          pending.get(msg.id)(msg);
          pending.delete(msg.id);
        }
      }
    });
    const cleanup = (code) => {
      if (finished) return;
      finished = true;
      try { child.stdin.end(); } catch {}
      setTimeout(() => {
        try { child.kill(); } catch {}
        if (code === 0) resolve(); else reject(new Error('mcp session failed'));
      }, 300);
    };
    const request = (method, params, ms) => {
      const id = nextId++;
      return new Promise((res, rej) => {
        const timer = setTimeout(() => {
          pending.delete(id);
          rej(new Error(`MCP 请求超时（${Math.round(ms / 1000)}s）：${method}`));
        }, ms);
        pending.set(id, (msg) => {
          clearTimeout(timer);
          res(msg);
        });
        try {
          child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
        } catch (e) {
          clearTimeout(timer);
          pending.delete(id);
          rej(e);
        }
      });
    };
    Promise.resolve()
      .then(async () => {
        const init = await request(
          'initialize',
          { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'metafacture-mcp-cli', version: PKG_VERSION } },
          20_000
        );
        if (init.error) throw new Error('initialize 失败: ' + JSON.stringify(init.error));
        child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
        const out = await requestFn({ request, timeoutMs });
        cleanup(0);
        return out;
      })
      .catch((err) => {
        if (stderrBuf && !quiet) process.stderr.write(stderrBuf);
        try { child.kill(); } catch {}
        reject(err);
      });
  });
}

async function rpc(method, params, timeoutMs) {
  try {
    return await daemonCall(method, params, timeoutMs);
  } catch (err) {
    // 回退：守护进程异常时保持可用
    let resp = null;
    await runMcp(async ({ request }) => {
      resp = await request(method, params, timeoutMs);
      return resp;
    }, timeoutMs);
    return resp && resp.result;
  }
}

async function callTool(name, args, timeoutSec) {
  const ms = (Number(timeoutSec) > 0 ? Number(timeoutSec) : DEFAULT_TIMEOUT) * 1000;
  let exitCode = 0;
  let resp;
  try {
    resp = await rpc('tools/call', { name, arguments: args }, ms);
  } catch (err) {
    console.log(`调用失败: ${err && err.message ? err.message : String(err)}`);
    process.exitCode = 1;
    return;
  }
  if (!resp) {
    console.log('调用失败: 空响应');
    process.exitCode = 1;
    return;
  }
  if (resp.error) {
    console.log('RPC_ERROR: ' + JSON.stringify(resp.error));
    exitCode = 1;
  } else {
    const text = (resp.content || []).map((c) => c.text || '').join('\n');
    console.log((resp.isError ? 'TOOL_ERROR:\n' : '') + text);
    if (resp.isError) exitCode = 1;
  }
  process.exitCode = exitCode;
}

async function listTools(keyword) {
  let exitCode = 0;
  try {
    const result = await rpc('tools/list', {}, 45_000);
    const kw = (keyword || '').toLowerCase();
    const tools = (result.tools || []).filter((t) => {
      if (!kw) return true;
      return t.name.toLowerCase().includes(kw) || (t.description || '').toLowerCase().includes(kw);
    });
    console.log(`共 ${result.tools.length} 个 MCP 工具，匹配 ${tools.length} 个：`);
    for (const t of tools) {
      const first = (t.description || '').split('\n')[0].slice(0, 140);
      console.log(`${t.name} — ${first}`);
    }
  } catch (err) {
    console.log('RPC_ERROR: ' + (err && err.message ? err.message : String(err)));
    exitCode = 1;
  }
  process.exitCode = exitCode;
}

async function daemonCmd(sub) {
  if (sub === 'stop') {
    try {
      const res = await daemonRequest({ cmd: 'stop' }, 3000);
      console.log(res && res.ok ? '守护进程已停止。' : '停止失败: ' + JSON.stringify(res));
    } catch {
      console.log('守护进程未在运行。');
    }
    return;
  }
  if (sub === 'status' || !sub) {
    try {
      const res = await daemonRequest({ cmd: 'ping' }, 1000);
      console.log(JSON.stringify({ running: true, pipe: pipeName(), ...(res.result || {}) }, null, 2));
    } catch {
      console.log(JSON.stringify({ running: false, pipe: pipeName() }, null, 2));
    }
    return;
  }
  throw new Error('用法：MetaFactureMCP.cmd daemon status|stop');
}

async function main() {
  if (process.argv[2] === '__daemon') {
    daemonMain();
    return;
  }
  const [cmd, ...rest] = process.argv.slice(2);
  if (!cmd || cmd === 'help' || cmd === '-h' || cmd === '--help') {
    printHelp();
    return;
  }
  if (cmd === 'version' || cmd === '--version' || cmd === '-V') {
    // eslint-disable-next-line global-require
    console.log(require('./dist/version.js').getVersionInfoText());
    return;
  }
  if (cmd === 'daemon' || cmd === '__daemon_cmd') {
    await daemonCmd(rest[0]);
    return;
  }
  if (cmd === 'list-tools' || cmd === 'list_tools' || cmd === 'list') {
    await listTools(rest.join(' ').trim());
    return;
  }
  if (cmd === 'call') {
    const tool = rest[0];
    if (!tool) throw new Error('缺少工具名。用法：MetaFactureMCP.cmd call <toolName> [jsonArgs|@file] [timeoutSec]');
    const argsRaw = rest[1] || '{}';
    const timeoutSec = rest[2] || DEFAULT_TIMEOUT;
    let args;
    try {
      args = parseToolArgs(argsRaw);
    } catch (e) {
      throw new Error(`参数不是合法 JSON：${e.message}\n请使用单行 JSON，或把 JSON 写入文件后传 @args.json`);
    }
    await callTool(tool, args, timeoutSec);
    return;
  }
  if (cmd === 'status') {
    await callTool('get_metafacture_status', {}, rest[0] || DEFAULT_TIMEOUT);
    return;
  }
  if (cmd === 'launch') {
    const projectPath = rest[0];
    const timeoutSec = rest[1] || DEFAULT_TIMEOUT;
    const args = {};
    if (projectPath) args.projectPath = path.resolve(projectPath);
    await callTool('launch_metafacture', args, timeoutSec);
    return;
  }
  if (cmd === 'attach') {
    const waitSeconds = rest[0] !== undefined ? Number(rest[0]) : 15;
    await callTool('attach_metafacture', Number.isFinite(waitSeconds) ? { waitSeconds } : {}, DEFAULT_TIMEOUT);
    return;
  }
  if (cmd === 'shutdown') {
    const mode = rest[0] || 'ask';
    await callTool('shutdown_metafacture', { unsavedChanges: mode }, DEFAULT_TIMEOUT);
    return;
  }
  if (cmd === 'doctor') {
    const v = require('./dist/version.js');
    console.log(v.getVersionBanner());
    const det = spawnSync(process.execPath, [SERVER, '--detect'], { encoding: 'utf8', cwd: ROOT });
    console.log((det.stdout || det.stderr || '').trim());
    console.log('\n--- MCP 状态 ---');
    await callTool('get_metafacture_status', {}, 60);
    return;
  }
  throw new Error(`未知命令：${cmd}\n运行 MetaFactureMCP.cmd help 查看用法。`);
}

main().catch((err) => {
  console.error(err && err.message ? err.message : String(err));
  process.exitCode = 1;
});
