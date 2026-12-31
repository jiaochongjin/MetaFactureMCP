/**
 * attach 脚本：用于接管用户“手动以管理员身份打开”的 MetaFacture。
 *
 * 用户在自己的 MetaFacture 中通过“工具 → 脚本 → 执行脚本文件...”运行本脚本后，
 * 脚本会在 %TEMP%/metafacture-mcp/attach-<pid>-<time>/ 下建立会话，
 * 安装与启动器相同的 UI 线程定时器（watcher），随后脚本返回，IDE 菜单保持可用。
 * MCP 服务端再通过文件 IPC 接管这个会话（与接管上一次会话遗留的 watcher 相同）。
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { ScriptManager } from './script-manager';
import { ATTACH_SESSION_PREFIX, SESSION_DIR_PREFIX } from './launcher';

export function buildAttachScript(): string {
  const template = new ScriptManager().loadTemplate('watcher');
  const line = 'IPC_BASE_DIR = r"{IPC_BASE_DIR}"';
  if (!template.includes(line)) {
    throw new Error('watcher.py 模板中缺少 IPC_BASE_DIR 占位行，attach 脚本无法生成');
  }
  const replacement = [
    '# attach script: create the session directory inside the manually started MetaFacture',
    'import System as _AttachSystem',
    '_attach_tmp = os.environ.get("TEMP") or os.environ.get("TMP") or _AttachSystem.IO.Path.GetTempPath()',
    `_attach_base = os.path.join(_attach_tmp, "${SESSION_DIR_PREFIX}")`,
    `_attach_prefix = "${ATTACH_SESSION_PREFIX}%d-" % os.getpid()`,
    '# running attach again in the same MetaFacture: ask the old attach watcher to exit',
    'if os.path.isdir(_attach_base):',
    '    for _old in os.listdir(_attach_base):',
    '        if _old.startswith(_attach_prefix):',
    '            try:',
    '                open(os.path.join(_attach_base, _old, "terminate.signal"), "w").close()',
    '            except Exception:',
    '                pass',
    'IPC_BASE_DIR = os.path.join(_attach_base, _attach_prefix + str(int(time.time())))',
    'if not os.path.isdir(IPC_BASE_DIR):',
    '    os.makedirs(IPC_BASE_DIR)',
  ].join('\n');
  return '# -*- coding: utf-8 -*-\n' + template.replace(line, replacement);
}

/** attach 脚本的固定存放路径：便于用户在文件对话框中找到它。 */
export function defaultAttachScriptPath(): string {
  const base = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  return path.join(base, 'MetaFacture-MCP', 'attach-metafacture-mcp.py');
}

export function writeAttachScript(target = defaultAttachScriptPath()): string {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, buildAttachScript(), 'utf-8');
  return target;
}