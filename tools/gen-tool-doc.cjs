#!/usr/bin/env node
/** 从 dist/bin.js 的 tools/list 生成《工具说明.md》（完整列出所有 MCP 工具、说明与参数）。 */
'use strict';
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(ROOT, '工具说明.md');
const pkg = require(path.join(ROOT, 'package.json'));
const { getCurrentEntry } = require(path.join(ROOT, 'dist', 'version.js'));

const GROUPS = [
  ['连接与生命周期', ['get_metafacture_status', 'launch_metafacture', 'shutdown_metafacture', 'attach_metafacture', 'wait', 'help', 'open_workspace', 'codesys']],
  ['工程与文件', ['create_project', 'open_project', 'save_project', 'save_project_as', 'close_project', 'get_project_info', 'get_project_structure', 'clean_all', 'set_project_info', 'set_active_application', 'list_applications', 'compare_projects', 'open_project_archive', 'save_project_archive', 'export_sources', 'project_report', 'export_native', 'import_native', 'export_plcopen_xml', 'import_plcopen_xml', 'find_references', 'rename_symbol']],
  ['POU / 数据类型 / 对象', ['create_pou', 'create_pou_batch', 'set_pou_code', 'get_pou_code', 'get_all_pou_code', 'create_dut', 'create_gvl', 'create_method', 'create_property', 'create_folder', 'delete_object', 'rename_object', 'move_object', 'create_persistent_vars', 'create_interface', 'create_action', 'create_text_list', 'import_text_list_file', 'create_image_pool', 'add_external_file', 'list_all_datatypes', 'list_all_signatures']],
  ['编译、构建与检查', ['compile_project', 'compile_with_auto_libs', 'get_compile_messages', 'application_build', 'check_online_change', 'get_compiler_version', 'set_compiler_version_to_newest', 'get_build_properties', 'set_build_properties', 'save_as_compiled_library', 'set_exclude_from_build', 'get_signature_crc']],
  ['任务、库与设备配置', ['list_tasks', 'create_task', 'add_pou_to_task', 'remove_pou_from_task', 'configure_task', 'list_libraries', 'add_library', 'remove_library', 'download_missing_libraries', 'get_library_reference', 'set_library_reference', 'list_device_repository', 'list_device_parameters', 'get_device_parameter', 'set_device_parameter', 'export_io_mappings_csv', 'import_io_mappings_csv', 'set_device_state', 'get_device_identification', 'add_device', 'update_device_type', 'plug_device', 'unplug_device', 'install_device_description', 'find_device_description', 'remove_device_description', 'scan_network_devices', 'verify_device_reachable', 'rebind_device_to_scan_result', 'set_nvl_sender', 'create_nvl_receiver', 'create_redundancy_config', 'get_devices', 'get_io_list']],
  ['在线、仿真、调试与文件', ['set_simulation_mode', 'connect_to_device', 'disconnect_from_device', 'download_to_device', 'start_stop_application', 'get_application_state', 'reset_application', 'read_variable', 'read_variables', 'write_variable', 'write_variables', 'force_variables', 'unforce_variables', 'list_forced_variables', 'monitor_variables', 'source_download', 'source_upload', 'plc_file_list', 'plc_file_transfer', 'plc_file_delete', 'create_boot_application', 'read_running_version_online', 'sim_test', 'debug_status', 'breakpoint_set', 'breakpoint_on_change', 'breakpoint_clear', 'debug_watch', 'debug_step', 'debug_continue', 'trace_setup', 'trace_record']],
  ['Visu 可视化', null], // 所有 visu_* + desktop_screenshot / desktop_click
  ['图形化、检索、批量与版本', ['create_graphical', 'read_graphical', 'search_code', 'get_outline', 'get_signature', 'checkpoint', 'get_changes', 'revert_object', 'batch', 'get_version_info']],
  ['符号配置、用户与其它上游扩展', ['list_project_users', 'add_project_user', 'remove_project_user', 'grant_object_access', 'add_device_user', 'find_symbol_config', 'list_configured_symbols', 'get_symbol_config_settings', 'create_symbol_config', 'set_symbol_config_settings', 'set_symbol_access', 'set_signature_access_bulk', 'export_symbol_xsd', 'get_plc_settings', 'set_plc_settings', 'get_text_lines', 'edit_text_lines', 'alarm_list', 'alarm_status', 'alarm_acknowledge', 'alarm_history', 'create_alarm_history', 'hmi_list', 'hmi_delete_screen', 'hmi_template']],
];

function fetchTools(timeoutMs = 30000) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(ROOT, 'dist', 'bin.js'), '--workspace', path.join(ROOT, 'workspace')], { cwd: ROOT, stdio: ['pipe', 'pipe', 'pipe'] });
    let buf = '', id = 1;
    const pending = new Map();
    const timer = setTimeout(() => { try { child.kill(); } catch {} reject(new Error('tools/list timeout')); }, timeoutMs);
    child.stdout.on('data', (d) => {
      buf += d.toString();
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
        if (!line) continue;
        try { const m = JSON.parse(line); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } } catch {}
      }
    });
    const req = (method, params) => new Promise((res) => {
      const rid = id++;
      pending.set(rid, res);
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: rid, method, params }) + '\n');
    });
    (async () => {
      const init = await req('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'doc-gen', version: '1.0.0' } });
      if (init.error) throw new Error(JSON.stringify(init.error));
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
      const list = await req('tools/list', {});
      clearTimeout(timer);
      try { child.stdin.end(); } catch {}
      setTimeout(() => { try { child.kill(); } catch {} }, 200);
      resolve(list.result.tools);
    })().catch((e) => { clearTimeout(timer); reject(e); });
  });
}

function paramSummary(schema) {
  const props = (schema && schema.properties) || {};
  const names = Object.keys(props);
  if (!names.length) return '无';
  const req = new Set((schema && schema.required) || []);
  return names.map((n) => {
    const p = props[n] || {};
    const t = p.type || (p.anyOf ? 'any' : '');
    return `${n}${t ? `(${t})` : ''}${req.has(n) ? '*' : ''}`;
  }).join('、') + '（* 为必填）';
}

(async () => {
  const tools = await fetchTools();
  const used = new Set();
  const categorySections = [];
  for (const [title, list] of GROUPS) {
    let members = [];
    if (list) members = tools.filter((t) => list.includes(t.name));
    else members = tools.filter((t) => t.name.startsWith('visu_') || t.name === 'desktop_screenshot' || t.name === 'desktop_click');
    members.forEach((t) => used.add(t.name));
    if (members.length) categorySections.push({ title, members });
  }
  const rest = tools.filter((t) => !used.has(t.name));
  if (rest.length) categorySections.push({ title: '其他工具', members: rest });

  const entry = getCurrentEntry();
  const lines = [];
  lines.push('# MetaFacture MCP 工具说明');
  lines.push('');
  lines.push(`当前版本：**v${entry.version}**（发布日期：${entry.date}）｜共 **${tools.length}** 个 MCP 工具。`);
  lines.push('');
  lines.push('本文件由 `tools/gen-tool-doc.cjs` 根据 MCP Server 实际注册的 `tools/list` 自动生成，列出全部可用工具、功能说明和参数。');
  lines.push('');
  lines.push('## 怎么调用');
  lines.push('');
  lines.push('- 让豆包或其他 AI 直接读取工具包目录下的 `SKILL.md` 即可开始调用，无需安装或改 MCP 客户端配置。');
  lines.push('- 人工/脚本直接调用：`<包目录>\\MetaFactureMCP.cmd list-tools [关键词]` 查看工具；`MetaFactureMCP.cmd call <tool> @args.json [timeoutSec]` 调用工具（参数写入 UTF-8 JSON 文件）。');
  lines.push('- 首次使用先执行 `MetaFactureMCP.cmd status`；未就绪时执行 `MetaFactureMCP.cmd launch [工程路径]`（UAC 弹窗点一次“是”）。');
  lines.push('');
  lines.push('## 工具分类总览');
  lines.push('');
  lines.push('| 分类 | 工具数 |');
  lines.push('|---|---:|');
  for (const s of categorySections) lines.push(`| ${s.title} | ${s.members.length} |`);
  lines.push('');
  for (const s of categorySections) {
    lines.push(`## ${s.title}`);
    lines.push('');
    for (const t of s.members) {
      const desc = String(t.description || '').replace(/\s+/g, ' ').trim();
      lines.push(`### \`${t.name}\``);
      lines.push('');
      lines.push(desc);
      lines.push('');
      lines.push(`- 参数：${paramSummary(t.inputSchema)}`);
      lines.push('');
    }
  }
  fs.writeFileSync(OUT, lines.join('\n'), 'utf8');
  console.log(`已生成 ${OUT}，共 ${tools.length} 个工具，${categorySections.length} 个分类`);
})();
