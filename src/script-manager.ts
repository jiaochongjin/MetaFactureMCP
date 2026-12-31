/**
 * Python 脚本模板加载与 {PARAM} 插值。
 * 模板位于 src/scripts（编译后复制到 dist/scripts）。不缓存：每次调用重新读盘，
 * 修改脚本后无需重启 MCP 即可生效。
 */

import * as fs from 'fs';
import * as path from 'path';
import { ScriptParams } from './types';

export class ScriptManager {
  private scriptsDir: string;

  constructor(scriptsDir?: string) {
    this.scriptsDir = scriptsDir ?? path.join(__dirname, 'scripts');
  }

  /** 同步读取模板文件。 */
  loadTemplate(name: string): string {
    const fileName = name.endsWith('.py') ? name : `${name}.py`;
    const filePath = path.join(this.scriptsDir, fileName);
    if (!fs.existsSync(filePath)) {
      throw new Error(`脚本模板不存在: ${filePath}`);
    }
    return fs.readFileSync(filePath, 'utf-8');
  }

  /**
   * 把模板中的 {KEY} 替换为参数值。
   * 这里不做自动转义：调用方需按 Python 上下文自行处理反斜杠/三引号。
   * 使用函数式替换，避免值里的 $& / $$ 被 String.replace 当成替换模式。
   */
  interpolate(template: string, params: ScriptParams): string {
    let result = template;
    for (const [key, value] of Object.entries(params)) {
      const pattern = new RegExp(`\\{${key}\\}`, 'g');
      result = result.replace(pattern, () => String(value));
    }
    return result;
  }

  /** 用两个换行拼接多个脚本片段。 */
  combineScripts(...scripts: string[]): string {
    return scripts.join('\n\n');
  }

  /** 加载模板并插值。 */
  prepareScript(name: string, params: ScriptParams): string {
    const template = this.loadTemplate(name);
    return this.interpolate(template, params);
  }

  /** 在主脚本前拼接 helper 脚本，再统一插值。 */
  prepareScriptWithHelpers(
    name: string,
    params: ScriptParams,
    helpers: string[]
  ): string {
    // 所有在线工具都需要设备凭据预注册 helper，避免弹出“设备用户登录”对话框。
    let allHelpers = helpers;
    let allParams = params;
    if (helpers.includes('ensure_online_connection') && !helpers.includes('register_device_credentials')) {
      allHelpers = ['register_device_credentials', ...helpers];
    }
    if (allHelpers.includes('register_device_credentials')) {
      allParams = {
        ...params,
        DEVICE_USER: params.DEVICE_USER ?? pyLiteral(rememberedDeviceUser(params.PROJECT_FILE_PATH)),
        DEVICE_PASSWORD: params.DEVICE_PASSWORD ?? pyLiteral(rememberedDevicePassword(params.PROJECT_FILE_PATH)),
      };
    }
    const helperContents = allHelpers.map((h) => this.loadTemplate(h));
    const mainTemplate = this.loadTemplate(name);
    const combined = this.combineScripts(...helperContents, mainTemplate);
    return this.interpolate(combined, allParams);
  }
}

/** Python 字符串字面量（JSON 转义规则对 Python 双引号字符串同样有效）。 */
export function pyLiteral(v: string): string {
  return JSON.stringify(v);
}

/** 用于 r"{...}" 原始字符串：Windows 路径不允许双引号，这里仅做保险转义。 */
export function pyRaw(v: string): string {
  return v.replace(/"/g, '\\"');
}

/** 用于 """...""" 三引号代码块：反斜杠加倍、三引号转义。 */
export function pyTriple(v: string): string {
  return v.replace(/\\/g, '\\\\').replace(/"""/g, '\\"\\"\\"');
}

/**
 * 本次会话中显式传入过的设备凭据，按工程路径保存，
 * 后续没有凭据参数的在线工具（读写变量、启停等）自动复用。
 */
const sessionCredentials = new Map<string, { user: string; password: string }>();

function credKey(projectPath: string | undefined): string {
  return (projectPath ?? '').replace(/^'|'$/g, '').replace(/\//g, '\\').toLowerCase();
}

export function rememberDeviceCredentials(
  user: string | undefined,
  password: string | undefined,
  projectPath?: string
): void {
  if (user && password) sessionCredentials.set(credKey(projectPath), { user, password });
}

/** 读取该工程应使用的设备用户名：会话内记住的 > METAFACTURE_DEVICE_USER 环境变量 > ''。 */
export function rememberedDeviceUser(projectPath?: string): string {
  return (
    sessionCredentials.get(credKey(projectPath))?.user ||
    process.env.METAFACTURE_DEVICE_USER ||
    ''
  );
}

/** 读取该工程应使用的设备密码：会话内记住的 > METAFACTURE_DEVICE_PASSWORD 环境变量 > ''。 */
export function rememberedDevicePassword(projectPath?: string): string {
  return (
    sessionCredentials.get(credKey(projectPath))?.password ||
    process.env.METAFACTURE_DEVICE_PASSWORD ||
    ''
  );
}