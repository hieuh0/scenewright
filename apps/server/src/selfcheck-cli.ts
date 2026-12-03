/**
 * `scenewright selfcheck [--project <id>] [--json] [--timeout <s>]`: ask the
 * extension to check that the Flow tab's controls can still be found (pure
 * DOM lookup, nothing is clicked) and print the result.
 */
import { parseArgs } from 'node:util';
import type { SelfCheckRecord } from './selfcheck/self-check-store.js';

export interface SelfCheckCliDeps {
  baseUrl: string;
  fetch: typeof fetch;
  out: (line: string) => void;
  err: (line: string) => void;
  sleep: (ms: number) => Promise<void>;
}

const USAGE = [
  'Usage: scenewright selfcheck [--project <id>] [--json] [--timeout <seconds>]',
  '  Checks the Flow tab for every control the drivers use. Nothing is clicked.',
  '  --project <id>   Check this project\'s Flow tab (default: the active project)',
  '  --json           Print the full result as JSON',
  '  --timeout <s>    How long to wait for the extension (default 60)',
].join('\n');

async function call(deps: SelfCheckCliDeps, method: string, path: string, body?: unknown): Promise<SelfCheckRecord> {
  const response = await deps.fetch(`${deps.baseUrl}${path}`, {
    method,
    headers: body === undefined ? {} : { 'content-type': 'application/json' },
    body: body === undefined ? null : JSON.stringify(body),
  });
  const text = await response.text();
  let data: unknown;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    throw new Error(`HTTP ${response.status}: ${text.slice(0, 200)}`);
  }
  if (!response.ok) {
    const message = typeof data === 'object' && data && 'error' in data ? String(data.error) : text;
    throw new Error(`HTTP ${response.status}: ${message}`);
  }
  return data as SelfCheckRecord;
}

const MARK: Record<string, string> = { found: 'ok', missing: 'MISSING', ambiguous: 'AMBIGUOUS', not_shown: '-' };

function print(record: SelfCheckRecord, deps: SelfCheckCliDeps): void {
  const report = record.report;
  if (!report) {
    deps.out(`Self-check ${record.status}: ${record.error ?? 'no report'}`);
    return;
  }
  deps.out(`Self-check: ${report.ok ? 'PASS' : 'FAIL'} - ${report.summary}`);
  deps.out(`Tab: ${report.url}${report.on_detail_page ? ' (result page)' : ''}`);
  if (report.restriction) deps.out(`Flow warning (${report.restriction.kind}): ${report.restriction.text}`);
  deps.out(`Settings panel ${report.settings_open ? 'open' : 'closed'}, Flow Agent panel ${report.agent_panel_open ? 'open' : 'closed'}, ${report.result_count} result(s)`);
  for (const c of report.controls) {
    const line = `  ${(MARK[c.status] ?? c.status).padEnd(9)} ${c.key.padEnd(22)} ${c.need.padEnd(8)} /${c.pattern}/`;
    deps.out(c.note ? `${line}  (${c.note})` : line);
  }
}

export async function runSelfCheckCli(args: readonly string[], deps: SelfCheckCliDeps): Promise<number> {
  let values: { project?: string; json?: boolean; timeout?: string };
  try {
    ({ values } = parseArgs({
      args: [...args],
      options: { project: { type: 'string' }, json: { type: 'boolean', default: false }, timeout: { type: 'string', default: '60' } },
    }));
  } catch (error) {
    deps.err(`${(error as Error).message}\n${USAGE}`);
    return 2;
  }
  const timeoutS = Number(values.timeout);
  if (!Number.isFinite(timeoutS) || timeoutS <= 0 || timeoutS > 600) {
    deps.err(`--timeout must be between 1 and 600 seconds\n${USAGE}`);
    return 2;
  }
  try {
    let record = await call(deps, 'POST', '/selfcheck', values.project ? { project_id: values.project } : {});
    for (let waited = 0; record.status === 'pending' && waited < timeoutS * 1000; waited += 1000) {
      await deps.sleep(1000);
      record = await call(deps, 'GET', '/selfcheck');
    }
    if (values.json) deps.out(JSON.stringify(record, null, 2));
    else if (record.status === 'pending') deps.out(`Self-check still pending after ${timeoutS}s; read it later with GET /selfcheck`);
    else print(record, deps);
    return record.status === 'done' && record.report?.ok === true ? 0 : 1;
  } catch (error) {
    deps.err(`scenewright: ${(error as Error).message}`);
    return 1;
  }
}
