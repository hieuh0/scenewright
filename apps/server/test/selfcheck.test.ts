import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SelfCheckReport } from '@scenewright/shared';
import { runSelfCheckCli } from '../src/selfcheck-cli.js';
import { pinExtension } from '../src/repositories/extension-pin-repository.js';
import { SelfCheckStore, type SelfCheckRecord } from '../src/selfcheck/self-check-store.js';
import { json } from './helpers.js';
import { FLOW_PROJECT_ID, FakeExtension, createQueueTestEnv, seedProject, type QueueTestEnv } from './queue-helpers.js';

const ORIGIN = `chrome-extension://${'a'.repeat(32)}`;
const PROJECT_URL = `https://flow.google.com/project/${FLOW_PROJECT_ID}`;

function report(over: Partial<SelfCheckReport> = {}): SelfCheckReport {
  return {
    checked_at: '2026-12-04T00:00:00.000Z',
    url: PROJECT_URL,
    on_project: true,
    expected_project_url: PROJECT_URL,
    on_detail_page: false,
    settings_open: false,
    agent_panel_open: false,
    model_label: 'Nano Banana 2.1',
    result_count: 2,
    restriction: null,
    controls: [
      { key: 'submitButton', group: 'composer', need: 'required', status: 'found', count: 1, pattern: '^Start generation$', note: null },
      { key: 'mode.image', group: 'settings', need: 'required', status: 'not_shown', count: 0, pattern: '(^|\\s)Image$', note: 'only shown while the settings panel is open' },
    ],
    ok: true,
    summary: 'All required controls found',
    ...over,
  };
}

describe('self-check API', () => {
  let env: QueueTestEnv;
  beforeEach(async () => {
    env = await createQueueTestEnv();
    pinExtension(env.app.db, 'a'.repeat(32));
  });
  afterEach(async () => {
    await env.cleanup();
  });

  async function connectExtension(): Promise<void> {
    const ext = new FakeExtension('ext-1');
    env.app.queue.connect(ext);
    await env.app.queue.receive(ext, { type: 'hello', extension_version: '0.1.0', flow_tab_url: null });
  }

  const post = (url: string, payload: unknown, origin?: string) =>
    env.app.inject({ method: 'POST', url, payload: payload as Record<string, unknown>, headers: origin ? { origin } : {} });

  it('refuses a request while the extension is not connected, and has nothing to show yet', async () => {
    const refused = await post('/selfcheck', {});
    expect(refused.statusCode).toBe(409);
    expect(refused.json<{ error: string }>().error).toMatch(/extension is not connected/);
    expect((await env.app.inject({ method: 'GET', url: '/selfcheck' })).statusCode).toBe(404);
    expect((await post('/selfcheck', { project_id: 'nope' })).statusCode).toBe(404);
  });

  it('hands the request to the extension with the project tab, stores its report and shows it', async () => {
    const { project } = await seedProject(env.app);
    await connectExtension();
    // The extension is already waiting when the person asks.
    const waiting = env.app.inject({ method: 'GET', url: '/selfcheck/next?wait_s=5' });
    const requested = json<SelfCheckRecord>(await post('/selfcheck', { project_id: project.id }), 202);
    expect(requested).toMatchObject({ status: 'pending', flow_project_url: PROJECT_URL, report: null });
    expect(json(await waiting, 200)).toEqual({ id: requested.id, flow_project_url: PROJECT_URL, open: [], requested_at: requested.requested_at });

    // Without the extension's origin nobody can post a result (a page could forge a pass).
    expect((await post(`/selfcheck/${requested.id}/result`, { report: report(), error: null })).statusCode).toBe(403);
    expect((await post(`/selfcheck/${requested.id}/result`, { report: report(), error: null }, 'https://evil.example')).statusCode).toBe(403);
    // Nor can another installed extension.
    expect((await post(`/selfcheck/${requested.id}/result`, { report: report(), error: null }, `chrome-extension://${'b'.repeat(32)}`)).statusCode).toBe(403);
    expect((await post(`/selfcheck/${requested.id}/result`, { report: null, error: null }, ORIGIN)).statusCode).toBe(400);
    expect((await post(`/selfcheck/${requested.id}/result`, { report: { ok: true }, error: null }, ORIGIN)).statusCode).toBe(400);
    expect((await post('/selfcheck/other/result', { report: report(), error: null }, ORIGIN)).statusCode).toBe(404);

    const done = json<SelfCheckRecord>(await post(`/selfcheck/${requested.id}/result`, { report: report(), error: null }, ORIGIN), 200);
    expect(done.status).toBe('done');
    expect(json<SelfCheckRecord>(await env.app.inject({ method: 'GET', url: '/selfcheck' }), 200)).toMatchObject({ status: 'done', report: report() });
    expect((await post(`/selfcheck/${requested.id}/result`, { report: report(), error: null }, ORIGIN)).statusCode).toBe(409);
    // Nothing pending any more.
    expect((await env.app.inject({ method: 'GET', url: '/selfcheck/next?wait_s=0' })).statusCode).toBe(204);
  });

  it('uses the active project, and no tab when the project has no Flow project', async () => {
    await connectExtension();
    expect(json<SelfCheckRecord>(await post('/selfcheck', {}), 202).flow_project_url).toBeNull();
    const { project } = await seedProject(env.app);
    expect(json<SelfCheckRecord>(await post('/selfcheck', {}), 202).flow_project_url).toBe(PROJECT_URL);
    json(await env.app.inject({ method: 'PUT', url: '/active-project', payload: { project_id: project.id } }), 200);
    const pending = json<{ id: string }>(await env.app.inject({ method: 'GET', url: '/selfcheck/next?wait_s=0' }), 200);
    // The newer request replaced the older one.
    expect(pending.id).toBe(json<SelfCheckRecord>(await env.app.inject({ method: 'GET', url: '/selfcheck' }), 200).id);
  });

  it('stores an error from the extension instead of a report', async () => {
    await connectExtension();
    const requested = json<SelfCheckRecord>(await post('/selfcheck', {}), 202);
    const done = json<SelfCheckRecord>(await post(`/selfcheck/${requested.id}/result`, { report: null, error: 'The Flow tab cannot be reached' }, ORIGIN), 200);
    expect(done).toMatchObject({ status: 'done', report: null, error: 'The Flow tab cannot be reached' });
  });

  it('passes the panels a survey opens, and refuses names that could make or remove content', async () => {
    await connectExtension();
    const requested = json<SelfCheckRecord>(await post('/selfcheck', { open: ['Characters', 'Create character'] }), 202);
    expect(requested.open).toEqual(['Characters', 'Create character']);
    expect(json<{ open: string[] }>(await env.app.inject({ method: 'GET', url: '/selfcheck/next?wait_s=0' }), 200).open).toEqual(['Characters', 'Create character']);
    for (const name of ['Start generation', 'Create', 'Delete', 'Download media', 'Send', 'Save']) {
      expect((await post('/selfcheck', { open: [name] })).statusCode, name).toBe(400);
    }
    expect((await post('/selfcheck', { open: Array(9).fill('a') })).statusCode).toBe(400);
    // Typing into the prompt box and Escape are allowed steps, whatever the text says.
    expect((await post('/selfcheck', { open: ['type:@', 'key:Escape', 'type:send it'] })).statusCode).toBe(202);
  });

  it('validates the long-poll wait', async () => {
    expect((await env.app.inject({ method: 'GET', url: '/selfcheck/next?wait_s=31' })).statusCode).toBe(400);
  });
});

describe('self-check store', () => {
  it('expires a request nobody answered and limits waiting long polls', async () => {
    let now = Date.parse('2026-12-04T00:00:00Z');
    const store = new SelfCheckStore({ expireMs: 1000, maxWaiters: 1, now: () => now });
    const first = store.next(60_000);
    expect(await store.next(60_000)).toBeNull(); // over the waiter limit: answered at once
    const record = store.request(null);
    expect(await first).toMatchObject({ id: record.id });
    now += 2000;
    expect(store.latest()?.status).toBe('expired');
    expect(store.latest()?.error).toMatch(/did not answer/);
    expect(() => store.complete(record.id, { report: null, error: 'late' })).toThrow(/already expired/);
    const late = store.next(60_000);
    store.close();
    expect(await late).toBeNull();
  });

  it('gives a waiting place back as soon as its caller goes away', async () => {
    const store = new SelfCheckStore({ maxWaiters: 1 });
    const gone = new AbortController();
    const stale = store.next(60_000, gone.signal);
    expect(await store.next(60_000)).toBeNull(); // the only place is taken
    gone.abort();
    expect(await stale).toBeNull();
    const fresh = store.next(60_000); // held again, not answered at once
    const record = store.request(null);
    expect(await fresh).toMatchObject({ id: record.id });
    expect(await store.next(60_000, AbortSignal.abort())).toMatchObject({ id: record.id }); // a pending request is still handed out
    store.close();
  });
});

describe('scenewright selfcheck', () => {
  function deps(answers: { status: number; body: unknown }[]) {
    const calls: string[] = [];
    const out: string[] = [];
    const err: string[] = [];
    const fetch = vi.fn((url: string, init: { method: string; body: string | null }) => {
      calls.push(`${init.method} ${url}${init.body ? ` ${init.body}` : ''}`);
      const answer = answers.shift() ?? { status: 500, body: { error: 'no answer' } };
      return Promise.resolve(new Response(JSON.stringify(answer.body), { status: answer.status }));
    });
    const sleep = vi.fn(() => Promise.resolve());
    return {
      calls,
      out,
      err,
      sleep,
      deps: { baseUrl: 'http://127.0.0.1:8787', fetch: fetch as unknown as typeof globalThis.fetch, out: (l: string) => out.push(l), err: (l: string) => err.push(l), sleep },
    };
  }
  const pending = { id: 'c1', status: 'pending', report: null, error: null };

  it('requests a check, waits for the extension and prints a pass', async () => {
    const t = deps([
      { status: 202, body: pending },
      { status: 200, body: pending },
      { status: 200, body: { ...pending, status: 'done', report: report() } },
    ]);
    expect(await runSelfCheckCli(['--project', 'p1'], t.deps)).toBe(0);
    expect(t.calls).toEqual(['POST http://127.0.0.1:8787/selfcheck {"project_id":"p1"}', 'GET http://127.0.0.1:8787/selfcheck', 'GET http://127.0.0.1:8787/selfcheck']);
    expect(t.out[0]).toBe('Self-check: PASS - All required controls found');
    expect(t.out.some((l) => l.includes('submitButton') && l.includes('/^Start generation$/'))).toBe(true);
    expect(t.out.some((l) => l.includes('only shown while the settings panel is open'))).toBe(true);
  });

  it('exits 1 on a failed check, an extension error, a timeout or an HTTP error', async () => {
    const failed = deps([{ status: 202, body: { ...pending, status: 'done', report: report({ ok: false, summary: '1 required control(s) not found: submitButton (missing)' }) } }]);
    expect(await runSelfCheckCli([], failed.deps)).toBe(1);
    expect(failed.out[0]).toMatch(/^Self-check: FAIL - 1 required control/);

    const errored = deps([{ status: 202, body: { ...pending, status: 'done', error: 'The Flow tab cannot be reached' } }]);
    expect(await runSelfCheckCli(['--json'], errored.deps)).toBe(1);
    expect(JSON.parse(errored.out.join('\n'))).toMatchObject({ error: 'The Flow tab cannot be reached' });

    const slow = deps([{ status: 202, body: pending }, { status: 200, body: pending }, { status: 200, body: pending }]);
    expect(await runSelfCheckCli(['--timeout', '2'], slow.deps)).toBe(1);
    expect(slow.sleep).toHaveBeenCalledTimes(2);
    expect(slow.out[0]).toMatch(/still pending after 2s/);

    const offline = deps([{ status: 409, body: { error: 'The Scenewright extension is not connected' } }]);
    expect(await runSelfCheckCli([], offline.deps)).toBe(1);
    expect(offline.err[0]).toBe('scenewright: HTTP 409: The Scenewright extension is not connected');
  });

  it('rejects bad options', async () => {
    const t = deps([]);
    expect(await runSelfCheckCli(['--timeout', '0'], t.deps)).toBe(2);
    expect(await runSelfCheckCli(['--bogus'], t.deps)).toBe(2);
    expect(t.calls).toEqual([]);
  });
});
