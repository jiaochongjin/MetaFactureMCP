import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { ScriptManager, pyLiteral, pyRaw, pyTriple, rememberDeviceCredentials } from '../src/script-manager';

describe('script-manager', () => {
  const sm = new ScriptManager();

  it('interpolate 替换所有同名占位符，且不受 $& 等替换模式影响', () => {
    const tpl = 'A="{X}" B="{X}" C="{Y}"';
    const out = sm.interpolate(tpl, { X: '$&$1$$', Y: 'ok' });
    expect(out).toBe('A="$&$1$$" B="$&$1$$" C="ok"');
  });

  it('pyLiteral / pyRaw / pyTriple 转义正确', () => {
    expect(pyLiteral('a"b\\c')).toBe('"a\\"b\\\\c"');
    expect(pyRaw('C:\\work\\demo.project')).toBe('C:\\work\\demo.project');
    expect(pyTriple('x = "a\\b"\n(* """doc""" *)')).toBe('x = "a\\\\b"\n(* \\"\\"\\"doc\\"\\"\\" *)');
  });

  it('prepareScript 加载真实模板并插值（watcher + create_dut）', () => {
    const script = sm.prepareScript('watcher', { IPC_BASE_DIR: 'C:\\Temp\\metafacture-mcp\\abc' });
    expect(script).toContain('IPC_BASE_DIR = r"C:\\Temp\\metafacture-mcp\\abc"');
    expect(script).toContain('WATCHER_VERSION = "1.0.0"');
    expect(script).not.toContain('{IPC_BASE_DIR}');
  });

  it('create_dut 模板支持 declarationCode 与 SET_DECLARATION', () => {
    const script = sm.prepareScript('create_dut', {
      DUT_NAME: 'ST_Motor',
      DUT_TYPE_STR: 'Structure',
      PARENT_PATH: 'Application',
      DECLARATION_CONTENT: pyTriple('TYPE ST_Motor :\nSTRUCT\n    bRun : BOOL; (* 运行 *)\nEND_STRUCT\nEND_TYPE'),
      SET_DECLARATION: 'True',
      PROJECT_FILE_PATH: 'C:\\work\\demo.project',
      APPLICATION_PATH: '""',
    });
    expect(script).toContain('SET_DECLARATION = True');
    expect(script).toContain('bRun : BOOL; (* 运行 *)');
    expect(script).not.toContain('{DECLARATION_CONTENT}');
  });

  it('create_pou 模板包含语言映射并修复了 DECLARATION_CODE 引用', () => {
    const script = sm.prepareScript('create_pou', {
      POU_NAME: 'PLC_PRG',
      POU_TYPE_STR: 'Program',
      IMPL_LANGUAGE_STR: 'ST',
      PARENT_PATH: 'Application',
      DECLARATION_CONTENT: '',
      IMPLEMENTATION_CONTENT: '',
      SET_DECLARATION: 'False',
      SET_IMPLEMENTATION: 'False',
      PROJECT_FILE_PATH: 'C:\\work\\demo.project',
      APPLICATION_PATH: '""',
    });
    expect(script).toContain('LANG_ATTR_MAP');
    expect(script).toContain('ImplementationLanguages');
    expect(script).not.toContain('DECLARATION_CODE');
  });

  it('create_project 模板支持 .approj 应用工程与默认 SINSEGYE 设备', () => {
    const script = sm.prepareScript('create_project', {
      PROJECT_FILE_PATH: 'C:\\work\\demo.approj',
      DEVICE_NAME: pyRaw('Sinsegye x86_64-Linux-SM-CNC'),
    });
    expect(script).toContain("DEFAULT_DEVICE = 'Sinsegye x86_64-Linux-SM-CNC'");
    expect(script).toContain("want_approj = PROJECT_FILE_PATH.lower().endswith('.approj')");
    expect(script).toContain('project.save_as(PROJECT_FILE_PATH)');
  });

  it('ensure_project_open 同时检查完整文件名锁与旧 basename 锁', () => {
    const script = sm.prepareScriptWithHelpers('read_variable', {
      PROJECT_FILE_PATH: 'C:\\work\\demo.approj',
      APPLICATION_PATH: '""',
      VARIABLE_PATH: 'Application.PLC_PRG.iCount',
      LOGIN_WAIT_SECONDS: '20',
    }, ['ensure_project_open']);
    expect(script).toContain('lock_candidates = [project_path + ".~u", base + ".~u"]');
  });

  describe('prepareScriptWithHelpers', () => {
    const savedUser = process.env.METAFACTURE_DEVICE_USER;
    const savedPwd = process.env.METAFACTURE_DEVICE_PASSWORD;

    beforeEach(() => {
      delete process.env.METAFACTURE_DEVICE_USER;
      delete process.env.METAFACTURE_DEVICE_PASSWORD;
    });

    afterEach(() => {
      if (savedUser === undefined) delete process.env.METAFACTURE_DEVICE_USER;
      else process.env.METAFACTURE_DEVICE_USER = savedUser;
      if (savedPwd === undefined) delete process.env.METAFACTURE_DEVICE_PASSWORD;
      else process.env.METAFACTURE_DEVICE_PASSWORD = savedPwd;
    });

    it('在线工具自动注入 register_device_credentials 并读取环境变量凭据', () => {
      process.env.METAFACTURE_DEVICE_USER = 'admin';
      process.env.METAFACTURE_DEVICE_PASSWORD = 'secret';
      const script = sm.prepareScriptWithHelpers(
        'read_variable',
        {
          PROJECT_FILE_PATH: 'C:\\work\\demo.project',
          APPLICATION_PATH: '""',
          VARIABLE_PATH: 'Application.PLC_PRG.iCount',
          LOGIN_WAIT_SECONDS: '20',
        },
        ['ensure_project_open', 'select_application', 'ensure_online_connection']
      );
      expect(script.indexOf('def ensure_project_open')).toBeGreaterThan(-1);
      expect(script.indexOf('def ensure_online_connection')).toBeGreaterThan(-1);
      expect(script.indexOf('DEVICE_USER = "admin"')).toBeGreaterThan(-1);
      expect(script.indexOf('DEVICE_PASSWORD = "secret"')).toBeGreaterThan(-1);
      // helper 必须排在主脚本之前
      expect(script.indexOf('def ensure_project_open')).toBeLessThan(script.indexOf('VARIABLE_PATH = "Application.PLC_PRG.iCount"'));
    });

    it('会话内记住的设备凭据优先于环境变量', () => {
      process.env.METAFACTURE_DEVICE_USER = 'envuser';
      process.env.METAFACTURE_DEVICE_PASSWORD = 'envpwd';
      const proj = 'C:\\work\\demo_cred.project';
      rememberDeviceCredentials('tooluser', 'toolpwd', proj);
      const script = sm.prepareScriptWithHelpers(
        'connect_to_device',
        {
          PROJECT_FILE_PATH: proj,
          APPLICATION_PATH: '""',
          LOGIN_WAIT_SECONDS: '20',
        },
        ['ensure_project_open', 'select_application', 'ensure_online_connection']
      );
      expect(script).toContain('DEVICE_USER = "tooluser"');
      expect(script).toContain('DEVICE_PASSWORD = "toolpwd"');
    });
  });
});