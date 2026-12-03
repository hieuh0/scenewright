import { afterEach, describe, expect, it, vi } from 'vitest';
import WebSocket from 'ws';
import type { ServerMessage } from '@scenewright/shared';
import { runCli } from '../src/queue-cli.js';
import { isAllowedExtensionOrigin } from '../src/routes/queue.js';
import { createQueueTestEnv, type QueueTestEnv } from './queue-helpers.js';

const EXTENSION_ORIGIN = `chrome-extension://${'a'.repeat(32)}`;

describe('scenewright queue CLI', () => {
  function deps(responses: Record<string, unknown>) {
    const calls: { method: string; url: string; body: unknown }[] = [];
    const out: string[] = [];
    const err: string[] = [];
    const fakeFetch = vi.fn((url: string, init: { method: string; body: string | null }) => {
      calls.push({ method: init.method, url, body: init.body ? JSON.parse(init.body) : null });
      const key = `${init.method} ${url.replace('http://127.0.0.1:8787', '')}`;
      const status = key in responses ? 200 : 404;
      return Promise.resolve(new Response(JSON.stringify(responses[key] ?? { error: 'not found' }), { status }));
    });
    return { calls, out, err, deps: { baseUrl: 'http://127.0.0.1:8787', fetch: fakeFetch as unknown as typeof fetch, out: (l: string) => out.push(l), err: (l: string) => err.push(l) } };
  }

  it('resumes with an explicit confirmation and pauses with a reason', async () => {
    const t = deps({ 'POST /queue/resume': { pause: { paused: false } }, 'POST /queue/pause': { pause: { paused: true } } });
    expect(await runCli(['queue', 'resume'], t.deps)).toBe(0);
    expect(await runCli(['queue', 'pause', 'checking', 'credits'], t.deps)).toBe(0);
    expect(t.calls).toEqual([
      { method: 'POST', url: 'http://127.0.0.1:8787/queue/resume', body: { confirm: true } },
      { method: 'POST', url: 'http://127.0.0.1:8787/queue/pause', body: { detail: 'checking credits' } },
    ]);
    expect(t.out).toEqual(['Queue resumed.', 'Queue paused.']);
  });

  it('prints status, reports HTTP errors and shows usage', async () => {
    const t = deps({ 'GET /queue': { pause: { paused: true, reason: 'captcha' } } });
    expect(await runCli(['queue', 'status'], t.deps)).toBe(0);
    expect(t.out[0]).toContain('"reason": "captcha"');
    const failing = deps({});
    expect(await runCli(['queue', 'resume'], failing.deps)).toBe(1);
    expect(failing.err[0]).toMatch(/HTTP 404/);
    expect(await runCli(['jobs'], failing.deps)).toBe(2);
  });
});

describe('extension socket', () => {
  let env: QueueTestEnv | null = null;
  afterEach(async () => {
    await env?.cleanup();
    env = null;
  });

  it('accepts only chrome-extension origins (optionally one pinned id)', () => {
    expect(isAllowedExtensionOrigin(EXTENSION_ORIGIN, undefined)).toBe(true);
    expect(isAllowedExtensionOrigin(EXTENSION_ORIGIN, 'b'.repeat(32))).toBe(false);
    expect(isAllowedExtensionOrigin('https://flow.google.com', undefined)).toBe(false);
    expect(isAllowedExtensionOrigin(undefined, undefined)).toBe(false);
  });

  it('greets the extension over a real WebSocket on 127.0.0.1 and refuses web pages', async () => {
    env = await createQueueTestEnv();
    await env.app.listen({ host: '127.0.0.1', port: 0 });
    const address = env.app.server.address();
    if (!address || typeof address === 'string') throw new Error('no address');
    const url = `ws://127.0.0.1:${address.port}/ws/extension`;

    const socket = new WebSocket(url, { origin: EXTENSION_ORIGIN });
    const welcome = new Promise<ServerMessage>((resolve, reject) => {
      socket.once('message', (data: Buffer) => resolve(JSON.parse(data.toString()) as ServerMessage));
      socket.once('error', reject);
    });
    await new Promise<void>((resolve, reject) => {
      socket.once('open', () => resolve());
      socket.once('error', reject);
    });
    socket.send(JSON.stringify({ type: 'hello', extension_version: '0.1.0', flow_tab_url: null }));
    expect(await welcome).toMatchObject({ type: 'welcome', pause: { paused: false } });
    await vi.waitFor(async () => {
      const status = JSON.parse((await env!.app.inject({ method: 'GET', url: '/queue' })).body) as { extension_connected: boolean };
      expect(status.extension_connected).toBe(true);
    });
    socket.close();

    const page = new WebSocket(url, { origin: 'https://evil.example' });
    const status = await new Promise<number>((resolve) => {
      page.once('unexpected-response', (_req, res) => resolve(res.statusCode ?? 0));
      page.once('error', () => resolve(-1));
    });
    expect(status).toBe(403);
  });
});
