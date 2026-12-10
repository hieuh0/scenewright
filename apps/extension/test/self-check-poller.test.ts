import { describe, expect, it, vi } from 'vitest';
import type { SelfCheckReport } from '@scenewright/shared';
import { SelfCheckPoller, runSelfCheckInTab, type SelfCheckOutcome, type TabsApi } from '../src/background/self-check-poller.js';

const BASE = 'http://127.0.0.1:8787';
const PROJECT_URL = 'https://flow.google.com/project/72da1ed2-b6c8-4b31-aae9-fecaf509cf67';
const REPORT = { ok: true, summary: 'All required controls found' } as SelfCheckReport;

function fakeFetch(responses: Response[]) {
  const calls: { url: string; method: string; body: unknown }[] = [];
  const fn = vi.fn((url: string, init?: RequestInit) => {
    calls.push({ url, method: init?.method ?? 'GET', body: typeof init?.body === 'string' ? JSON.parse(init.body) : null });
    const next = responses.shift();
    return next ? Promise.resolve(next) : Promise.reject(new Error('connection refused'));
  });
  return { calls, fetch: fn as unknown as typeof fetch };
}

const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });

describe('self-check poller', () => {
  it('long-polls, runs a requested check once and posts the result', async () => {
    const request = { id: 'chk-1', flow_project_url: PROJECT_URL, status: 'pending' };
    const { calls, fetch } = fakeFetch([new Response(null, { status: 204 }), json(request), json({ ok: true }), json(request)]);
    const run = vi.fn((): Promise<SelfCheckOutcome> => Promise.resolve({ report: REPORT, error: null }));
    const poller = new SelfCheckPoller({ baseUrl: BASE, fetch, run, sleep: () => Promise.resolve() });

    expect(await poller.pollOnce()).toBe('idle');
    expect(await poller.pollOnce()).toBe('handled');
    // The server still lists the request until it stores the result: not run twice.
    expect(await poller.pollOnce()).toBe('idle');

    expect(run).toHaveBeenCalledTimes(1);
    expect(run).toHaveBeenCalledWith({ id: 'chk-1', flow_project_url: PROJECT_URL, open: [] });
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      `GET ${BASE}/selfcheck/next?wait_s=25`,
      `GET ${BASE}/selfcheck/next?wait_s=25`,
      `POST ${BASE}/selfcheck/chk-1/result`,
      `GET ${BASE}/selfcheck/next?wait_s=25`,
    ]);
    expect(calls[2]?.body).toEqual({ report: REPORT, error: null });
  });

  it('posts the error when the check itself throws', async () => {
    const { calls, fetch } = fakeFetch([json({ id: 'chk-2', flow_project_url: null }), json({ ok: true })]);
    const poller = new SelfCheckPoller({ baseUrl: BASE, fetch, run: () => Promise.reject(new Error('no tab')), sleep: () => Promise.resolve() });
    expect(await poller.pollOnce()).toBe('handled');
    expect(calls[1]?.body).toEqual({ report: null, error: 'no tab' });
  });

  it('rejects malformed requests and failed posts, and only talks to 127.0.0.1', async () => {
    const log = vi.fn();
    const bad = fakeFetch([json({ id: '../../x', flow_project_url: 'https://evil.example/' })]);
    const run = vi.fn(() => Promise.resolve({ report: REPORT, error: null }));
    expect(await new SelfCheckPoller({ baseUrl: BASE, fetch: bad.fetch, run, sleep: () => Promise.resolve(), log }).pollOnce()).toBe('error');
    expect(run).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledWith('self-check poll failed: malformed self-check request');

    const refused = fakeFetch([json({ id: 'chk-3', flow_project_url: null }), json({ error: 'forbidden' }, 403)]);
    expect(await new SelfCheckPoller({ baseUrl: BASE, fetch: refused.fetch, run, sleep: () => Promise.resolve(), log }).pollOnce()).toBe('error');
    expect(log).toHaveBeenLastCalledWith('self-check poll failed: result refused: HTTP 403');

    expect(() => new SelfCheckPoller({ baseUrl: 'http://example.com:8787', fetch: bad.fetch, run, sleep: () => Promise.resolve() })).toThrow(/127\.0\.0\.1/);
  });

  it('keeps polling with a pause after errors until stopped', async () => {
    const { fetch } = fakeFetch([]);
    const sleeps: number[] = [];
    let poller: SelfCheckPoller | null = null;
    const sleep = (ms: number) => {
      sleeps.push(ms);
      if (sleeps.length === 2) poller?.stop();
      return Promise.resolve();
    };
    poller = new SelfCheckPoller({ baseUrl: BASE, fetch, run: () => Promise.resolve({ report: null, error: null }), sleep });
    poller.start();
    await vi.waitFor(() => expect(poller?.active).toBe(false));
    expect(sleeps).toEqual([5000, 5000]);
  });

  it('pauses after an idle answer that came back at once instead of asking again in a tight loop', async () => {
    // The server answers 204 at once while all its waiting places are taken (e.g. by polls of a reloaded worker).
    const instant = Array.from({ length: 3 }, () => new Response(null, { status: 204 }));
    const { calls, fetch } = fakeFetch(instant);
    let clock = 0;
    const sleeps: number[] = [];
    let poller: SelfCheckPoller | null = null;
    const sleep = (ms: number) => {
      sleeps.push(ms);
      if (sleeps.length === 3) poller?.stop();
      return Promise.resolve();
    };
    poller = new SelfCheckPoller({ baseUrl: BASE, fetch, run: () => Promise.resolve({ report: null, error: null }), sleep, now: () => (clock += 5) });
    poller.start();
    await vi.waitFor(() => expect(poller?.active).toBe(false));
    expect(calls).toHaveLength(3);
    expect(sleeps).toEqual([5000, 5000, 5000]);
  });

  it('asks again at once after a long poll the server held until it timed out', async () => {
    const held = Array.from({ length: 2 }, () => new Response(null, { status: 204 }));
    const { calls, fetch } = fakeFetch(held);
    let clock = 0;
    const sleeps: number[] = [];
    let poller: SelfCheckPoller | null = null;
    const sleep = (ms: number) => {
      sleeps.push(ms);
      poller?.stop();
      return Promise.resolve();
    };
    poller = new SelfCheckPoller({ baseUrl: BASE, fetch, run: () => Promise.resolve({ report: null, error: null }), sleep, now: () => (clock += 12_500) });
    poller.start();
    await vi.waitFor(() => expect(poller?.active).toBe(false));
    // Two held polls in a row without a pause; the third call fails (no answer left) and only then pauses.
    expect(calls).toHaveLength(3);
    expect(sleeps).toEqual([5000]);
  });
});

function fakeTabs(tabs: { id: number; url: string; status: string; active?: boolean }[], answer: unknown = { ok: true, report: REPORT }) {
  const created: string[] = [];
  const asked: number[] = [];
  const api: TabsApi = {
    query: () => Promise.resolve(tabs),
    create: ({ url }) => {
      created.push(url);
      tabs.push({ id: 99, url, status: 'loading' });
      return Promise.resolve({ id: 99 });
    },
    get: (id) => {
      const tab = tabs.find((t) => t.id === id);
      if (!tab) return Promise.reject(new Error('no tab'));
      const snapshot = { ...tab };
      tab.status = 'complete'; // loads by the next look
      return Promise.resolve(snapshot);
    },
    sendMessage: (id) => {
      asked.push(id);
      return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer);
    },
  };
  return { api, created, asked };
}

describe('self-check tab selection', () => {
  const sleep = () => Promise.resolve();

  it('uses the open project tab', async () => {
    const t = fakeTabs([
      { id: 1, url: 'https://flow.google.com/', status: 'complete', active: true },
      { id: 2, url: `${PROJECT_URL}/edit/abc`, status: 'complete' },
    ]);
    expect(await runSelfCheckInTab(t.api, { id: 'c', flow_project_url: PROJECT_URL }, sleep)).toEqual({ report: REPORT, error: null });
    expect(t.asked).toEqual([2]);
    expect(t.created).toEqual([]);
  });

  it('opens the project when no tab shows it, and waits for it to load', async () => {
    const t = fakeTabs([{ id: 1, url: 'https://flow.google.com/', status: 'complete' }]);
    await runSelfCheckInTab(t.api, { id: 'c', flow_project_url: PROJECT_URL }, sleep);
    expect(t.created).toEqual([PROJECT_URL]);
    expect(t.asked).toEqual([99]);
  });

  it('uses any Flow tab when no project is known, else opens Flow', async () => {
    const t = fakeTabs([{ id: 5, url: 'https://flow.google.com/', status: 'complete' }]);
    await runSelfCheckInTab(t.api, { id: 'c', flow_project_url: null }, sleep);
    expect(t.asked).toEqual([5]);
    const none = fakeTabs([]);
    await runSelfCheckInTab(none.api, { id: 'c', flow_project_url: null }, sleep);
    expect(none.created).toEqual(['https://flow.google.com/']);
  });

  it('explains an unreachable content script or a failing check', async () => {
    const tabs = () => [{ id: 1, url: PROJECT_URL, status: 'complete' }];
    expect((await runSelfCheckInTab(fakeTabs(tabs(), new Error('no receiver')).api, { id: 'c', flow_project_url: PROJECT_URL }, sleep)).error).toMatch(/reload it/);
    expect((await runSelfCheckInTab(fakeTabs(tabs(), { ok: false, error: 'boom' }).api, { id: 'c', flow_project_url: PROJECT_URL }, sleep)).error).toBe('boom');
  });

  it('stops waiting for a tab that never loads', async () => {
    const t = fakeTabs([{ id: 1, url: PROJECT_URL, status: 'loading' }]);
    t.api.get = () => Promise.resolve({ id: 1, status: 'loading' });
    const outcome = await runSelfCheckInTab(t.api, { id: 'c', flow_project_url: PROJECT_URL }, sleep);
    expect(outcome.error).toMatch(/did not finish loading/);
    expect(t.asked).toEqual([]);
  });
});
