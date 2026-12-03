#!/usr/bin/env node
import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

/**
 * `scenewright queue status|pause [reason]|resume`: control the job queue of a
 * running server from a terminal. Resuming is a user action on purpose: the
 * queue pauses itself on any Flow warning and never resumes on its own.
 */

export interface CliDeps {
  baseUrl: string;
  fetch: typeof fetch;
  out: (line: string) => void;
  err: (line: string) => void;
}

const USAGE = [
  'Usage: scenewright queue <command>',
  '  queue status            Show pause state, active work and job counts',
  '  queue pause [reason]    Stop starting new work (work already in Flow finishes)',
  '  queue resume            Resume after a pause (for example after a Flow warning you have checked)',
].join('\n');

async function call(deps: CliDeps, method: string, path: string, body?: unknown): Promise<unknown> {
  const response = await deps.fetch(`${deps.baseUrl}${path}`, {
    method,
    headers: body === undefined ? {} : { 'content-type': 'application/json' },
    body: body === undefined ? null : JSON.stringify(body),
  });
  const text = await response.text();
  const data: unknown = text ? JSON.parse(text) : null;
  if (!response.ok) {
    const message = typeof data === 'object' && data && 'error' in data ? String(data.error) : text;
    throw new Error(`HTTP ${response.status}: ${message}`);
  }
  return data;
}

export async function runCli(argv: readonly string[], deps: CliDeps): Promise<number> {
  const [group, command, ...rest] = argv;
  if (group !== 'queue' || !command) {
    deps.err(USAGE);
    return 2;
  }
  try {
    if (command === 'status') {
      deps.out(JSON.stringify(await call(deps, 'GET', '/queue'), null, 2));
      return 0;
    }
    if (command === 'pause') {
      const detail = rest.join(' ').trim();
      await call(deps, 'POST', '/queue/pause', detail ? { detail } : {});
      deps.out('Queue paused.');
      return 0;
    }
    if (command === 'resume') {
      await call(deps, 'POST', '/queue/resume', { confirm: true });
      deps.out('Queue resumed.');
      return 0;
    }
    deps.err(USAGE);
    return 2;
  } catch (error) {
    deps.err(`scenewright: ${(error as Error).message}`);
    return 1;
  }
}

function isMain(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return import.meta.url === pathToFileURL(realpathSync(entry)).href;
  } catch {
    return false;
  }
}

if (isMain()) {
  const port = process.env.SCENEWRIGHT_PORT || '8787';
  runCli(process.argv.slice(2), {
    baseUrl: `http://127.0.0.1:${port}`,
    fetch,
    out: (line) => console.log(line),
    err: (line) => console.error(line),
  }).then(
    (code) => process.exit(code),
    (error: unknown) => {
      console.error(error);
      process.exit(1);
    },
  );
}
