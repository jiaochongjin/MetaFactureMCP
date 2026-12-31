import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createMcpServer } from '../src/server';
import { ServerConfig } from '../src/types';

const EXPECTED_TOOLS = [
  'remove_pou_from_task',
  'update_device_type',
  'add_device',
  'create_boot_application',
  'source_download',
  'source_upload',
  'plc_file_list',
  'plc_file_transfer',
  'plc_file_delete',
  'save_project_archive',
  'save_as_compiled_library',
  'export_native',
  'import_native',
  'set_project_info',
  'get_compiler_version',
  'set_compiler_version_to_newest',
  'set_active_application',
  'set_nvl_sender',
  'create_nvl_receiver',
  'create_redundancy_config',
  'application_build',
  'check_online_change',
  'get_signature_crc',
  'set_exclude_from_build',
  'list_device_parameters',
  'get_device_parameter',
  'set_device_parameter',
  'export_io_mappings_csv',
  'import_io_mappings_csv',
  'set_device_state',
  'get_device_identification',
  'configure_task',
  'compare_projects',
  'get_plc_settings',
  'set_plc_settings',
  'get_text_lines',
  'edit_text_lines',
  'get_build_properties',
  'set_build_properties',
  'open_project_archive',
  'install_device_description',
  'find_device_description',
  'remove_device_description',
  'plug_device',
  'unplug_device',
  'download_missing_libraries',
  'get_library_reference',
  'set_library_reference',
  'create_persistent_vars',
  'create_interface',
  'create_action',
  'list_project_users',
  'add_project_user',
  'remove_project_user',
  'create_text_list',
  'import_text_list_file',
  'create_image_pool',
  'add_external_file',
  'scan_network_devices',
  'verify_device_reachable',
  'rebind_device_to_scan_result',
  'grant_object_access',
  'add_device_user',
  'remove_library',
  'find_symbol_config',
  'list_all_signatures',
  'list_all_datatypes',
  'list_configured_symbols',
  'get_symbol_config_settings',
  'create_symbol_config',
  'set_symbol_config_settings',
  'set_symbol_access',
  'set_signature_access_bulk',
  'export_symbol_xsd',
  'read_running_version_online',
  'visu_design_guide',
  'visu_list_elements',
  'visu_create_page_export',
  'visu_create_pages_export',
  'visu_check_layout',
  'visu_preview_svg',
  'visu_capture_frame_template',
  'visu_sync_pages',
  'visu_examples',
  'search_code',
  'get_outline',
  'get_signature',
  'checkpoint',
  'get_changes',
  'revert_object',
  'export_sources',
  'project_report',
  'get_devices',
  'get_io_list',
  'sim_test',
  'create_graphical',
  'trace_setup',
  'trace_record',
  'debug_status',
  'breakpoint_set',
  'breakpoint_on_change',
  'breakpoint_clear',
  'debug_watch',
  'debug_step',
  'debug_continue',
  'alarm_list',
  'alarm_status',
  'alarm_acknowledge',
  'alarm_history',
  'create_alarm_history',
  'hmi_list',
  'hmi_delete_screen',
  'hmi_template',
  'wait',
  'batch',
  'help',
  'open_workspace',
  'codesys',
  'visu_unicode_strings',
  'visu_runtime_regression',
  'desktop_screenshot',
  'desktop_click',
  'get_metafacture_status',
  'launch_metafacture',
  'shutdown_metafacture',
  'attach_metafacture',
  'create_project',
  'open_project',
  'save_project',
  'save_project_as',
  'close_project',
  'get_project_info',
  'get_project_structure',
  'clean_all',
  'compile_project',
  'compile_with_auto_libs',
  'get_compile_messages',
  'export_plcopen_xml',
  'import_plcopen_xml',
  'get_pou_code',
  'get_all_pou_code',
  'create_pou',
  'create_pou_batch',
  'set_pou_code',
  'create_dut',
  'create_gvl',
  'create_method',
  'create_property',
  'create_folder',
  'delete_object',
  'rename_object',
  'move_object',
  'find_references',
  'rename_symbol',
  'list_applications',
  'list_tasks',
  'create_task',
  'add_pou_to_task',
  'list_libraries',
  'add_library',
  'list_device_repository',
  'set_simulation_mode',
  'connect_to_device',
  'disconnect_from_device',
  'download_to_device',
  'start_stop_application',
  'get_application_state',
  'reset_application',
  'read_variable',
  'read_variables',
  'write_variable',
  'write_variables',
  'force_variables',
  'unforce_variables',
  'list_forced_variables',
  'monitor_variables',
  'get_version_info',
];

describe('MCP 协议层（InMemoryTransport）', () => {
  let tmpDir: string;
  let client: Client;

  beforeAll(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mf_server_'));
    const fakeExe = path.join(tmpDir, 'MetaFacture.exe');
    fs.writeFileSync(fakeExe, 'MZ');
    const config: ServerConfig = {
      serverVersion: '1.0.0-test',
      mode: 'headless',
      installDir: tmpDir,
      exePath: fakeExe,
      profileName: 'CODESYS V3.5 SP18 Patch 88',
      metafactureVersion: '1.2.3.1-beta',
      codesysVersion: '3.5.18.88',
      workspaceDir: tmpDir,
      timeoutMs: 5000,
      autoLaunch: true,
      keepAlive: true,
      fallbackHeadless: false,
      verbose: false,
      debug: false,
    };
    const { server } = createMcpServer(config);
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    client = new Client({ name: 'test-client', version: '0.0.1' });
    await client.connect(clientTransport);
  });

  afterAll(async () => {
    try {
      await client.close();
    } catch {
      /* ignore */
    }
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  });

  it('注册了全部预期的工具，且每个工具都有描述与合法 inputSchema', async () => {
    const res = await client.listTools();
    const names = res.tools.map((t) => t.name);
    for (const n of EXPECTED_TOOLS) {
      expect(names, `缺少工具 ${n}`).toContain(n);
    }
    expect(names.length).toBe(EXPECTED_TOOLS.length);
    for (const t of res.tools) {
      expect(t.description && t.description.length).toBeGreaterThan(10);
      expect(t.inputSchema.type).toBe('object');
    }
  });

  it('提供 st-style-guide 与 user-guide 两个资源', async () => {
    const list = await client.listResources();
    const uris = list.resources.map((r) => r.uri);
    expect(uris).toContain('metafacture://st-style-guide');
    expect(uris).toContain('metafacture://user-guide');

    const style = await client.readResource({ uri: 'metafacture://st-style-guide' });
    const text = (style.contents[0] as any).text as string;
    expect(text).toContain('匈牙利');
    expect(text).toContain('OMAC');
    expect(text).toContain('fb');
    expect(text).toContain('中文');

    const guide = await client.readResource({ uri: 'metafacture://user-guide' });
    expect((guide.contents[0] as any).text).toContain('attach_metafacture');
  });

  it('get_metafacture_status 在 headless 模式下返回完整 JSON 状态', async () => {
    const res = await client.callTool({ name: 'get_metafacture_status', arguments: {} });
    const text = (res.content as Array<{ type: string; text: string }>)[0].text;
    const info = JSON.parse(text);
    expect(info.mode).toBe('headless');
    expect(info.state).toBe('stopped');
    expect(info.install.profileName).toBe('CODESYS V3.5 SP18 Patch 88');
    expect(info.install.codesysVersion).toBe('3.5.18.88');
    expect(typeof info.elevated).toBe('boolean');
    expect(Array.isArray(info.runningProcesses)).toBe(true);
  });

  it('create_pou 在写工程前就拒绝不合法的 IEC 标识符（isError）', async () => {
    const res = await client.callTool({
      name: 'create_pou',
      arguments: {
        projectFilePath: path.join(tmpDir, 'demo.project'),
        name: 'FB_Demo',
        type: 'FunctionBlock',
        language: 'ST',
        parentPath: 'Application',
        declarationCode:
          'FUNCTION_BLOCK FB_Demo\nVAR\n    r : BOOL; (* 单字母 s/t/d/m/h 等会冲突 *)\n    iValue : INT; (* 计数 *)\nEND_VAR\n',
      },
    });
    expect(res.isError).toBe(true);
    expect((res.content as Array<{ text: string }>)[0].text).toContain('已拒绝');
  });

  it('create_pou 拒绝枚举成员使用保留字', async () => {
    const res = await client.callTool({
      name: 'create_pou',
      arguments: {
        projectFilePath: path.join(tmpDir, 'demo.project'),
        name: 'FB_Demo2',
        type: 'FunctionBlock',
        parentPath: 'Application',
        declarationCode: 'FUNCTION_BLOCK FB_Demo2\nVAR\nEND_VAR\n\nTYPE E_Demo : (Method, Execute); END_TYPE\n',
      },
    });
    expect(res.isError).toBe(true);
    expect((res.content as Array<{ text: string }>)[0].text).toContain('Method');
  });

  it('set_pou_code 缺少代码参数时返回用法错误', async () => {
    const res = await client.callTool({
      name: 'set_pou_code',
      arguments: { projectFilePath: path.join(tmpDir, 'demo.project'), pouPath: 'Application/PLC_PRG' },
    });
    expect(res.isError).toBe(true);
    expect((res.content as Array<{ text: string }>)[0].text).toContain('至少提供一个');
  });
});