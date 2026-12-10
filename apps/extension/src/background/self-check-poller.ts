import type { SelfCheckReport } from '@scenewright/shared';

/**
 * Background side of the selector self-check. While the extension is linked
 * to the local server it long-polls `GET /selfcheck/next`; when a person asks
 * for a check (`scenewright selfcheck` or `POST /selfcheck`) it finds or opens
 * the Flow tab, asks the content script for a DOM-only report and posts it to
 * `POST /selfcheck/<id>/result`. Nothing here attaches the debugger; a survey
 * only presses the named tabs or panels before the report is read.
 */

export interface SelfCheckRequest {
  id: string;
  flow_project_url: string | null;
  /** Tabs or panels to press before reading the page (a survey); empty for a plain check. */
  open?: string[];
}

export interface SelfCheckOutcome {
  report: SelfCheckReport | null;
  error: string | null;
}

export interface PollerDeps {
  /** `http://127.0.0.1:<port>` */
  baseUrl: string;
  fetch: typeof fetch;
  run(request: SelfCheckRequest): Promise<SelfCheckOutcome>;
  sleep(ms: number): Promise<void>;
  log?(message: string): void;
  /** Clock for telling a held long poll from one the server answered at once (tests pass a fake). */
  now?: () => number;
}

const LONG_POLL_S = 25;
const RETRY_MS = 5000;
/**
 * An idle answer sooner than this was not a held long poll (the server had no
 * free waiting place, or kept listing a request already handled): pause
 * before asking again instead of asking thousands of times a second.
 */
const MIN_IDLE_POLL_MS = 1000;
const FLOW_ORIGIN = 'https://flow.google.com/';
const PROJECT_URL = /^https:\/\/flow\.google\.com\/project\/[0-9a-f-]{36}$/;

function parseRequest(data: unknown): SelfCheckRequest | null {
  if (typeof data !== 'object' || data === null) return null;
  const { id, flow_project_url: url } = data as Record<string, unknown>;
  if (typeof id !== 'string' || !/^[\w-]{1,128}$/.test(id)) return null;
  if (url !== null && (typeof url !== 'string' || !PROJECT_URL.test(url))) return null;
  const raw = (data as Record<string, unknown>).open ?? [];
  if (!Array.isArray(raw) || raw.length > 8 || !raw.every((name) => typeof name === 'string' && name.length > 0 && name.length <= 200)) return null;
  return { id, flow_project_url: url, open: raw as string[] };
}

export class SelfCheckPoller {
  private running = false;
  private controller: AbortController | null = null;
  private lastHandled: string | null = null;

  constructor(private readonly deps: PollerDeps) {
    if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(deps.baseUrl)) throw new Error(`Self-check server must be http://127.0.0.1:<port>: ${deps.baseUrl}`);
  }

  get active(): boolean {
    return this.running;
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    void this.loop();
  }

  stop(): void {
    this.running = false;
    this.controller?.abort();
    this.controller = null;
  }

  /** One long-poll round: returns after handling a request, a timeout (204) or an error. */
  async pollOnce(): Promise<'handled' | 'idle' | 'error'> {
    const controller = new AbortController();
    this.controller = controller;
    try {
      const response = await this.deps.fetch(`${this.deps.baseUrl}/selfcheck/next?wait_s=${LONG_POLL_S}`, { signal: controller.signal });
      if (response.status === 204) return 'idle';
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const request = parseRequest(await response.json());
      if (!request) throw new Error('malformed self-check request');
      // The server keeps answering with a pending request until its result arrives.
      if (request.id === this.lastHandled) return 'idle';
      this.lastHandled = request.id;
      let outcome: SelfCheckOutcome;
      try {
        outcome = await this.deps.run(request);
      } catch (error) {
        outcome = { report: null, error: error instanceof Error ? error.message : String(error) };
      }
      const posted = await this.deps.fetch(`${this.deps.baseUrl}/selfcheck/${encodeURIComponent(request.id)}/result`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(outcome),
        signal: controller.signal,
      });
      if (!posted.ok) throw new Error(`result refused: HTTP ${posted.status}`);
      return 'handled';
    } catch (error) {
      if (!controller.signal.aborted) this.deps.log?.(`self-check poll failed: ${(error as Error).message}`);
      return 'error';
    } finally {
      if (this.controller === controller) this.controller = null;
    }
  }

  private async loop(): Promise<void> {
    const now = this.deps.now ?? (() => Date.now());
    while (this.running) {
      const started = now();
      const result = await this.pollOnce();
      const quickIdle = result === 'idle' && now() - started < MIN_IDLE_POLL_MS;
      if ((result === 'error' || quickIdle) && this.running) await this.deps.sleep(RETRY_MS);
    }
  }
}

/** The slice of chrome.tabs the runner needs (tests pass a fake). */
export interface TabsApi {
  query(info: { url: string }): Promise<{ id?: number; url?: string; status?: string; active?: boolean }[]>;
  create(props: { url: string; active: boolean }): Promise<{ id?: number }>;
  get(tabId: number): Promise<{ id?: number; url?: string; status?: string }>;
  sendMessage(tabId: number, message: { kind: 'selfcheck'; expected_project_url: string | null; open: string[] }): Promise<unknown>;
}

const TAB_LOAD_MS = 30_000;

/**
 * Pick the tab to check: the expected project tab, else any Flow tab (only
 * when no project is expected), else open one. Then ask its content script.
 */
export async function runSelfCheckInTab(tabs: TabsApi, request: SelfCheckRequest, sleep: (ms: number) => Promise<void>): Promise<SelfCheckOutcome> {
  const open = await tabs.query({ url: `${FLOW_ORIGIN}*` });
  const expected = request.flow_project_url;
  let tab = expected ? open.find((t) => t.url?.startsWith(expected)) : (open.find((t) => t.active) ?? open[0]);
  if (!tab?.id) {
    const created = await tabs.create({ url: expected ?? FLOW_ORIGIN, active: true });
    if (created.id === undefined) return { report: null, error: 'Chrome did not open a Flow tab' };
    tab = { id: created.id };
  }
  const tabId = tab.id as number;
  for (let waited = 0; ; waited += 500) {
    const current = await tabs.get(tabId);
    if (current.status === 'complete') break;
    if (waited >= TAB_LOAD_MS) return { report: null, error: 'The Flow tab did not finish loading within 30 s' };
    await sleep(500);
  }
  try {
    const answer = (await tabs.sendMessage(tabId, { kind: 'selfcheck', expected_project_url: expected, open: request.open ?? [] })) as
      | { ok: true; report: SelfCheckReport }
      | { ok: false; error: string }
      | undefined;
    if (!answer) return { report: null, error: 'The Flow tab did not answer; reload it so the extension can reach it' };
    return answer.ok ? { report: answer.report, error: null } : { report: null, error: answer.error };
  } catch {
    return { report: null, error: 'The Flow tab cannot be reached; reload it so the extension can reach it' };
  }
}
