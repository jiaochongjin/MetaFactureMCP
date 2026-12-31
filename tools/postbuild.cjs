/**
 * 构建后置步骤：把 src/scripts 下的 Python 脚本模板同步到 dist/scripts。
 *
 * 不直接用 fs.cpSync / fs.rmSync(recursive)：在本机 Node 22 上这两个递归 API
 * 会导致进程以 0xC0000409 崩溃（且不抛异常），因此改为手写递归实现。
 */
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const srcDir = path.join(root, 'src', 'scripts');
const destDir = path.join(root, 'dist', 'scripts');

function rmrf(target) {
  let stat;
  try {
    stat = fs.lstatSync(target);
  } catch {
    return;
  }
  if (stat.isDirectory()) {
    for (const name of fs.readdirSync(target)) {
      rmrf(path.join(target, name));
    }
    fs.rmdirSync(target);
  } else {
    fs.unlinkSync(target);
  }
}

function copyDir(from, to) {
  fs.mkdirSync(to, { recursive: true });
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    const s = path.join(from, entry.name);
    const d = path.join(to, entry.name);
    if (entry.isDirectory()) copyDir(s, d);
    else fs.copyFileSync(s, d);
  }
}

rmrf(destDir);
copyDir(srcDir, destDir);
const copied = fs.readdirSync(destDir).filter((n) => n.endsWith('.py')).length;
console.log(`[postbuild] 已同步 ${copied} 个脚本模板到 dist/scripts`);

// 同步 Visu 原生模板与元件目录到 dist/visu（构建后的 generator.js 从 __dirname/templates 读取）
const visuSrc = path.join(root, 'src', 'visu');
for (const sub of ['templates', 'catalog']) {
  const from = path.join(visuSrc, sub);
  const to = path.join(root, 'dist', 'visu', sub);
  if (fs.existsSync(from)) {
    rmrf(to);
    copyDir(from, to);
  }
}
console.log('[postbuild] 已同步 Visu 模板与元件目录到 dist/visu');