import { spawn } from 'node:child_process';

export interface ProcessResult {
  code: number;
  stdout: string;
  stderr: string;
}

export interface ProcessOptions {
  timeoutMs?: number;
  cwd?: string;
}

/** Runs a command and resolves with its output; never uses a shell. */
export type ProcessRunner = (
  command: string,
  args: readonly string[],
  options?: ProcessOptions,
) => Promise<ProcessResult>;

/** The binary could not be started at all (usually not installed or not on PATH). */
export class CommandNotFoundError extends Error {
  constructor(readonly command: string) {
    super(`Command not found: ${command}`);
    this.name = 'CommandNotFoundError';
  }
}

export class ProcessTimeoutError extends Error {
  constructor(
    readonly command: string,
    readonly timeoutMs: number,
  ) {
    super(`${command} timed out after ${Math.round(timeoutMs / 1000)}s`);
    this.name = 'ProcessTimeoutError';
  }
}

const MAX_CAPTURE = 16 * 1024 * 1024;

/**
 * Spawn without a shell, stdin closed (AI CLIs append piped stdin to their
 * prompt), stdout and stderr captured. A non-zero exit resolves normally;
 * callers decide what failure means.
 */
export const runProcess: ProcessRunner = (command, args, options = {}) =>
  new Promise((resolvePromise, reject) => {
    const child = spawn(command, args, { cwd: options.cwd, stdio: ['ignore', 'pipe', 'pipe'] });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    let outSize = 0;
    let errSize = 0;
    let timedOut = false;
    const timer =
      options.timeoutMs === undefined
        ? undefined
        : setTimeout(() => {
            timedOut = true;
            child.kill('SIGKILL');
          }, options.timeoutMs);

    child.stdout.on('data', (chunk: Buffer) => {
      outSize += chunk.length;
      out.push(chunk);
      while (outSize > MAX_CAPTURE && out.length > 1) outSize -= out.shift()?.length ?? 0;
    });
    child.stderr.on('data', (chunk: Buffer) => {
      errSize += chunk.length;
      err.push(chunk);
      // Keep only the tail of noisy stderr (ffmpeg progress) to bound memory.
      while (errSize > MAX_CAPTURE && err.length > 1) errSize -= err.shift()?.length ?? 0;
    });
    child.on('error', (error: NodeJS.ErrnoException) => {
      if (timer) clearTimeout(timer);
      reject(error.code === 'ENOENT' ? new CommandNotFoundError(command) : error);
    });
    child.on('close', (code) => {
      if (timer) clearTimeout(timer);
      if (timedOut) {
        reject(new ProcessTimeoutError(command, options.timeoutMs ?? 0));
        return;
      }
      resolvePromise({
        code: code ?? -1,
        stdout: Buffer.concat(out).toString('utf8'),
        stderr: Buffer.concat(err).toString('utf8'),
      });
    });
  });

/** Last `max` characters, for error messages built from tool output. */
export function tail(text: string, max = 500): string {
  const trimmed = text.trim();
  return trimmed.length > max ? trimmed.slice(-max) : trimmed;
}
