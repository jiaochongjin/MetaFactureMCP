#!/usr/bin/env node
/**
 * metafacture-mcp CLI 入口。
 *
 * 常用参数：
 *   --metafacture-path <path>      MetaFacture.exe 或安装目录（默认自动探测）
 *   --metafacture-profile <name>   传给 --profile 的 profile 名（默认取安装目录下最新的 .profile.xml）
 *   --workspace <dir>              工程相对路径的基准目录（默认当前目录）
 *   --mode <persistent|headless>   运行模式（默认 persistent：常驻可见界面实例）
 *   --timeout <seconds>            单条命令默认超时（默认 180）
 *   --no-auto-launch               不在首次工具调用时自动启动 MetaFacture
 *   --no-keep-alive                MCP 服务退出时尝试关闭 MetaFacture（有未保存工程时保留）
 *   --detect                       只探测本机 MetaFacture 安装并打印结果
 *   --print-config                 打印可粘贴到 MCP 客户端的 JSON 配置
 *   --verbose / --debug            日志级别
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { Command } from 'commander';
import { detectInstalls, buildMcpConfig, MetaFactureInstall } from './detect';
import { ServerConfig, ExecutionMode } from './types';
import { runStdioServer } from './server';
import { getVersionBanner, getChangelogMarkdown } from './version';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const pkg = require('../package.json') as { version: string };

interface CliOptions {
  metafacturePath?: string;
  metafactureProfile?: string;
  workspace?: string;
  mode?: string;
  timeout?: string;
  autoLaunch?: boolean;
  keepAlive?: boolean;
  verbose?: boolean;
  debug?: boolean;
  detect?: boolean;
  printConfig?: boolean;
  version?: boolean;
  changelog?: boolean;
}

function printDetection(installs: MetaFactureInstall[]): void {
  console.log(`检测到 ${installs.length} 个 MetaFacture 安装：`);
  for (const inst of installs) {
    console.log('');
    console.log(`  安装目录:        ${inst.installDir}`);
    console.log(`  可执行文件:      ${inst.exePath}`);
    console.log(`  MetaFacture 版本: ${inst.version}`);
    console.log(`  CODESYS 版本:     ${inst.codesysVersion}`);
    console.log(`  使用 profile:    ${inst.profileName || '(未找到 .profile.xml)'}`);
    if (inst.profiles.length > 0) console.log(`  可用 profiles:   ${inst.profiles.join(' | ')}`);
    console.log(`  SP / Patch:      SP${inst.sp} / Patch ${inst.patch}`);
  }
}

function fail(message: string): never {
  process.stderr.write(`${message}\n`);
  process.exit(1);
}

async function main(): Promise<void> {
  const program = new Command();
  program
    .name('metafacture-mcp')
    .description('MetaFacture MCP server（驱动中科时代 MetaFacture / CODESYS V3.5 SP18 内核的 PLC 工程）')
    .option('-V, --version', '显示版本号与发布日期')
    .option('--changelog', '显示版本更新记录（含每个版本新增/调整/修复的工具）')
    .option('--metafacture-path <path>', 'MetaFacture.exe 或安装目录（默认自动探测；也可用环境变量 METAFACTURE_PATH）')
    .option('--metafacture-profile <name>', '传给 --profile= 的 profile 名，例如 "CODESYS V3.5 SP18 Patch 88"')
    .option('--workspace <dir>', '工程相对路径的基准目录（默认当前目录）')
    .option('--mode <mode>', 'persistent（默认，常驻可见界面实例）或 headless（每条命令 --noUI）', 'persistent')
    .option('--timeout <seconds>', '单条命令默认超时秒数', '180')
    .option('--no-auto-launch', '不在首次工具调用时自动启动 MetaFacture')
    .option('--no-keep-alive', 'MCP 服务退出时尝试关闭 MetaFacture（有未保存工程则保留）')
    .option('--verbose', '输出 info 级别日志到 stderr')
    .option('--debug', '输出 debug 级别日志到 stderr')
    .option('--detect', '只探测本机 MetaFacture 安装并打印结果')
    .option('--print-config', '打印可粘贴到 MCP 客户端的 JSON 配置');

  program.parse(process.argv);
  const opts = program.opts<CliOptions>();

  if (opts.version) {
    console.log(getVersionBanner());
    return;
  }
  if (opts.changelog) {
    console.log(getChangelogMarkdown());
    return;
  }

  const extraCandidates: string[] = [];
  if (opts.metafacturePath) extraCandidates.push(opts.metafacturePath);
  const installs = detectInstalls({ extraCandidates });

  if (opts.detect) {
    if (installs.length === 0) {
      fail(
        '未检测到 MetaFacture 安装。\n' +
          '请确认已安装 MetaFacture，或通过 --metafacture-path 指定 MetaFacture.exe / 安装目录（也可设置环境变量 METAFACTURE_PATH）。'
      );
    }
    printDetection(installs);
    return;
  }

  if (installs.length === 0) {
    fail(
      '未检测到 MetaFacture 安装。\n' +
        '请通过 --metafacture-path 指定 MetaFacture.exe 或安装目录（例如 "C:\\SINSEGYE Automation\\MetaFacture\\CODESYS\\Common\\MetaFacture.exe"），\n' +
        '或设置环境变量 METAFACTURE_PATH，然后重新启动 MCP 客户端。\n' +
        '可先运行 `metafacture-mcp --detect` 查看探测结果。'
    );
  }

  // 如果用户显式指定了 --metafacture-path 但没匹配上，直接报错而不是偷偷换成别的安装
  if (opts.metafacturePath) {
    const wanted = opts.metafacturePath.trim().replace(/^"+|"+$/g, '').replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase();
    const matched = installs.some((i) => {
      const exe = i.exePath.toLowerCase();
      const dir = i.installDir.toLowerCase();
      return exe === wanted || dir === wanted || wanted.startsWith(dir + '\\');
    });
    if (!matched) {
      fail(
        `指定的 --metafacture-path 无法定位到 MetaFacture.exe: ${opts.metafacturePath}\n` +
          '请确认路径指向 MetaFacture.exe、其所在的 Common 目录，或 MetaFacture 安装根目录。'
      );
    }
  }

  const install = installs[0];
  const profileName = (opts.metafactureProfile || process.env.METAFACTURE_PROFILE || install.profileName || '').trim();
  if (!profileName) {
    fail(
      `在 ${install.installDir} 下没有找到可用的 profile（*.profile.xml）。\n` +
        '请通过 --metafacture-profile 指定，例如 "CODESYS V3.5 SP18 Patch 88"。'
    );
  }

  const workspaceDir = path.resolve(opts.workspace || process.env.METAFACTURE_WORKSPACE || process.cwd());
  try {
    fs.mkdirSync(workspaceDir, { recursive: true });
  } catch (err) {
    fail(`无法创建/访问 workspace 目录 ${workspaceDir}: ${(err as Error).message}`);
  }

  if (opts.printConfig) {
    const binPath = path.resolve(__filename);
    const cfg = buildMcpConfig(install, binPath, { workspace: workspaceDir, command: process.execPath });
    // 同时把 profile 参数写在 args 里（buildMcpConfig 已包含 profileName）
    console.log(JSON.stringify(cfg, null, 2));
    return;
  }

  const mode = (opts.mode || process.env.METAFACTURE_MODE || 'persistent') as ExecutionMode;
  if (mode !== 'persistent' && mode !== 'headless') {
    fail(`未知的 --mode: ${opts.mode}（支持 persistent 或 headless）`);
  }
  const timeoutSec = Number(opts.timeout ?? '180');
  const timeoutMs = Number.isFinite(timeoutSec) && timeoutSec > 0 ? Math.round(timeoutSec * 1000) : 180_000;

  const config: ServerConfig = {
    serverVersion: pkg.version,
    mode,
    installDir: install.installDir,
    exePath: install.exePath,
    profileName,
    metafactureVersion: install.version,
    codesysVersion: install.codesysVersion,
    workspaceDir,
    timeoutMs,
    autoLaunch: opts.autoLaunch !== false,
    keepAlive: opts.keepAlive !== false,
    fallbackHeadless: false,
    verbose: opts.verbose === true,
    debug: opts.debug === true,
  };

  await runStdioServer(config);
}

main().catch((err: unknown) => {
  const message = err instanceof Error ? (err.stack || err.message) : String(err);
  process.stderr.write(`metafacture-mcp 启动失败: ${message}\n`);
  process.exit(1);
});