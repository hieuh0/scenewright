import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { RoleEntry } from '@scenewright/shared';
import { CommandNotFoundError, runProcess, tail, type ProcessRunner } from '../media/process.js';

/**
 * Headless invocations of the AI CLIs, ported from Flow Kit's
 * video_reviewer.py. Each CLI gets the least privilege that still works:
 * claude may only Read, agy is steered to its file-reading tool, codex runs
 * in a read-only sandbox with images passed as -i.
 */
export class CliProviderError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CliProviderError';
  }
}

export interface CliInvocation {
  command: string;
  args: string[];
  /** codex writes its answer to this file instead of stdout. */
  outputFile?: string;
}

export interface CliRequest {
  prompt: string;
  /** Images the CLI must look at (contact sheets). */
  images?: readonly string[];
}

export function cliTimeoutMs(): number {
  const seconds = Number(process.env.REVIEW_CLI_TIMEOUT_S ?? '120');
  return (Number.isFinite(seconds) && seconds > 0 ? seconds : 120) * 1000;
}

/**
 * agy is agentic: given a bare path it reaches for a shell command, which
 * headless mode auto-denies, returning an empty answer with exit 0. Pointing
 * it at its own file-reading tool keeps the read unprivileged.
 */
export const AGY_READ_STEER = 'Use your file-reading tool to read the image file(s). Do NOT run any shell command.';

function readInstruction(images: readonly string[]): string {
  if (images.length === 0) return '';
  if (images.length === 1) return `Read the image at ${images[0]}. `;
  return `Read the images at: ${images.join(', ')}, in that order. `;
}

function modelEffortArgs(role: RoleEntry): string[] {
  const args: string[] = [];
  if (role.model) args.push('--model', role.model);
  if (role.effort) args.push('--effort', role.effort);
  return args;
}

/** Build the argv for one CLI call. Pure: no process is started. */
export function buildCliInvocation(role: RoleEntry, request: CliRequest, codexOutputFile: string): CliInvocation {
  const images = request.images ?? [];
  const addDirs = [...new Set(images.map((image) => dirname(image)))].sort().flatMap((dir) => ['--add-dir', dir]);
  switch (role.provider) {
    case 'claude':
      return {
        command: 'claude',
        args: [
          '-p', `${readInstruction(images)}${request.prompt}`,
          ...(images.length > 0 ? ['--allowedTools', 'Read'] : []),
          '--output-format', 'text',
          ...addDirs,
          ...modelEffortArgs(role),
        ],
      };
    case 'agy': {
      // Let agy finish and report on its own just inside our timeout.
      const printTimeout = Math.max(10, Math.floor(cliTimeoutMs() / 1000) - 5);
      const steer = images.length > 0 ? `${readInstruction(images)}${AGY_READ_STEER} ` : '';
      // agy rejects --effort next to a model whose slug already names one.
      const effective = role.model ? { ...role, effort: null } : role;
      return {
        command: 'agy',
        args: ['-p', `${steer}${request.prompt}`, '--output-format', 'json', '--print-timeout', `${printTimeout}s`, ...addDirs, ...modelEffortArgs(effective)],
      };
    }
    case 'codex': {
      const args = ['exec', '--skip-git-repo-check', '--sandbox', 'read-only'];
      for (const image of images) args.push('-i', image);
      args.push('-o', codexOutputFile);
      if (role.model) args.push('-m', role.model);
      // codex has no --effort; -c parses its value as TOML, hence the quotes.
      if (role.effort) args.push('-c', `model_reasoning_effort="${role.effort}"`);
      args.push(request.prompt);
      return { command: 'codex', args, outputFile: codexOutputFile };
    }
    case 'manual':
      throw new CliProviderError(
        "This role is set to 'manual': the server cannot invoke it. Build contact sheets with POST /videos/:id/review-sheets, score them, then POST /videos/:id/review-submit.",
      );
  }
}

/** Pull the answer out of `agy --output-format json`, or explain why there is none. */
export function parseAgyEnvelope(raw: string): string {
  const text = raw.trim();
  if (!text) throw new CliProviderError('agy CLI returned no output');
  let envelope: unknown;
  try {
    envelope = JSON.parse(text);
  } catch {
    // Permission refusals and startup errors arrive as prose with exit code 0.
    throw new CliProviderError(`agy CLI returned non-JSON output: ${text.slice(0, 300)}`);
  }
  if (typeof envelope !== 'object' || envelope === null || Array.isArray(envelope)) {
    throw new CliProviderError(`agy CLI returned unexpected JSON: ${text.slice(0, 300)}`);
  }
  const env = envelope as { response?: unknown; denied_actions?: unknown; status?: unknown };
  const response = typeof env.response === 'string' ? env.response.trim() : '';
  const denied = Array.isArray(env.denied_actions) ? env.denied_actions : [];
  if (denied.length > 0) {
    // Any denial means the images may never have been read; a confident answer
    // written from the prompt text alone is worse than no answer.
    const names = denied
      .map((d) => (typeof d === 'object' && d !== null ? String((d as { display_name?: unknown; action?: unknown }).display_name ?? (d as { action?: unknown }).action) : String(d)))
      .join(', ');
    throw new CliProviderError(`agy CLI had tools auto-denied headlessly (${names}); its ${response.length}-character answer cannot be trusted to come from the images`);
  }
  if (env.status !== undefined && env.status !== null && env.status !== 'SUCCESS') {
    throw new CliProviderError(`agy CLI reported status=${JSON.stringify(env.status)}: ${text.slice(0, 300)}`);
  }
  if (!response) throw new CliProviderError('agy CLI returned an empty response');
  return response;
}

/** Runs a role's CLI and returns its raw text answer. */
export class CliRunner {
  constructor(private readonly runner: ProcessRunner = runProcess) {}

  async run(role: RoleEntry, request: CliRequest): Promise<string> {
    const scratch = await mkdtemp(join(tmpdir(), 'sw-cli-'));
    try {
      const invocation = buildCliInvocation(role, request, join(scratch, 'answer.txt'));
      let result;
      try {
        result = await this.runner(invocation.command, invocation.args, { timeoutMs: cliTimeoutMs() });
      } catch (error) {
        if (error instanceof CommandNotFoundError) throw new CliProviderError(`'${invocation.command}' CLI not found on PATH`);
        throw error;
      }
      if (result.code !== 0) {
        // claude puts the readable error on stdout, codex on stderr: keep both tails.
        const out = tail(result.stdout, 300);
        throw new CliProviderError(`${role.provider} CLI failed (exit ${result.code}): ${tail(result.stderr)}${out ? ` | stdout: ${out}` : ''}`);
      }
      if (role.provider === 'agy') return parseAgyEnvelope(result.stdout);
      if (invocation.outputFile) {
        const answer = (await readFile(invocation.outputFile, 'utf8').catch(() => '')).trim();
        if (!answer) throw new CliProviderError('codex CLI exited cleanly but wrote no answer to its output file');
        return answer;
      }
      const answer = result.stdout.trim();
      if (!answer) throw new CliProviderError(`${role.provider} CLI returned no output`);
      return answer;
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
  }
}

/** Extract a JSON object from an answer that may be fenced or wrapped in prose. */
export function extractJsonObject(raw: string): unknown {
  let text = raw.trim();
  const fence = /```(?:json)?\s*([\s\S]*?)```/i.exec(text);
  if (fence?.[1]) text = fence[1].trim();
  if (!text.startsWith('{')) {
    const start = text.indexOf('{');
    if (start < 0) throw new CliProviderError(`Answer contains no JSON object: ${text.slice(0, 200)}`);
    text = text.slice(start);
  }
  const end = text.lastIndexOf('}');
  if (end >= 0) text = text.slice(0, end + 1);
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new CliProviderError(`Answer JSON is malformed: ${text.slice(0, 200)}`);
  }
}
