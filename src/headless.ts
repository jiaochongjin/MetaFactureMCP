/**
 * headless（无界面）执行模式：每条命令启动一次
 *   MetaFacture.exe --profile="..." --noUI --runscript="<temp>.py"
 * 注意：MetaFacture.exe 的清单要求管理员权限，非提升进程无法启动它（与 persistent 模式相同）。
 */

import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { spawn } from 'child_process';
import { LauncherConfig, IpcResult, ScriptExecutor } from './types';
import { headlessLog } from './logger';

const SCRIPT_SUCCESS_MARKER = 'SCRIPT_SUCCESS';
const SCRIPT_ERROR_MARKER = 'SCRIPT_ERROR';
const DEFAULT_TIMEOUT_MS = 180_000;

export class HeadlessExecutor implements ScriptExecutor {
  private config: LauncherConfig;

  constructor(config: LauncherConfig) {
    this.config = config;
    if (!fs.existsSync(config.exePath)) {
      throw new Error(`MetaFacture 可执行文件不存在: ${config.exePath}`);
    }
  }

  async executeScript(scriptContent: string, timeoutMs?: number): Promise<IpcResult> {
    const timeout = Math.max(timeoutMs ?? 0, this.config.timeoutMs ?? DEFAULT_TIMEOUT_MS);
    const tempDir = os.tmpdir();
    const tempFileName = `metafacture_script_${Date.now()}_${Math.random()
      .toString(36)
      .substring(2, 9)}.py`;
    const tempFilePath = path.join(tempDir, tempFileName);

    const requestId = `headless_${Date.now()}`;
    const exeDir = path.dirname(this.config.exePath);

    try {
      // UTF-8 写入：脚本内可能含中文路径/变量名
      const normalized = scriptContent.replace(/\r\n/g, '\n');
      fs.writeFileSync(tempFilePath, normalized, 'utf-8');
      headlessLog.debug(`临时脚本已写入: ${tempFilePath}`);

      const quotedExe = `"${this.config.exePath}"`;
      const profileArg = `--profile="${this.config.profileName}"`;
      const scriptArg = `--runscript="${tempFilePath}"`;
      const fullCommand = `${quotedExe} ${profileArg} --noUI ${scriptArg}`;
      headlessLog.debug(`启动: ${fullCommand}`);

      const result = await new Promise<{
        code: number | null;
        stdout: string;
        stderr: string;
        error?: Error;
      }>((resolve) => {
        let stdoutData = '';
        let stderrData = '';
        const controller = new AbortController();

        const spawnEnv = { ...process.env };
        spawnEnv.PATH = `${exeDir};${spawnEnv.PATH || ''}`;

        const child = spawn(fullCommand, [], {
          windowsHide: true,
          signal: controller.signal,
          cwd: exeDir,
          env: spawnEnv,
          shell: true,
        });

        const timeoutId = setTimeout(() => {
          headlessLog.warn('进程执行超时');
          controller.abort();
        }, timeout);

        child.stdout.on('data', (data: Buffer) => {
          stdoutData += data.toString();
        });
        child.stderr.on('data', (data: Buffer) => {
          stderrData += data.toString();
        });
        child.on('error', (err: Error) => {
          clearTimeout(timeoutId);
          resolve({ code: 1, stdout: stdoutData, stderr: stderrData, error: err });
        });
        child.on('close', (code: number | null) => {
          clearTimeout(timeoutId);
          resolve({ code, stdout: stdoutData, stderr: stderrData });
        });

        controller.signal.addEventListener(
          'abort',
          () => {
            if (!child.killed) {
              child.kill('SIGTERM');
              setTimeout(() => {
                if (!child.killed) child.kill('SIGKILL');
              }, 2_000);
            }
            resolve({
              code: null,
              stdout: stdoutData,
              stderr: stderrData + '\nTIMEOUT: 进程已中止。',
            });
          },
          { once: true }
        );
      });

      let success = false;
      const combinedOutput = result.stdout;
      const stderrOutput = result.stderr;

      if (result.error) {
        success = false;
      } else if (
        combinedOutput.includes(SCRIPT_SUCCESS_MARKER) ||
        stderrOutput.includes(SCRIPT_SUCCESS_MARKER)
      ) {
        success = true;
      } else if (
        combinedOutput.includes(SCRIPT_ERROR_MARKER) ||
        stderrOutput.includes(SCRIPT_ERROR_MARKER)
      ) {
        success = false;
      } else {
        success = result.code === 0;
      }

      const finalOutput = success
        ? combinedOutput
        : `${stderrOutput}\n${combinedOutput}`.trim();

      return {
        requestId,
        success,
        output: finalOutput,
        error: success ? '' : result.error?.message || stderrOutput || `退出码 ${result.code}`,
        timestamp: Date.now(),
      };
    } finally {
      try {
        fs.unlinkSync(tempFilePath);
      } catch {
        headlessLog.debug(`清理临时脚本失败: ${tempFilePath}`);
      }
    }
  }
}