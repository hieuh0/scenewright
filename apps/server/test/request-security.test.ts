import { afterEach, describe, expect, it, vi } from 'vitest';
import WebSocket from 'ws';
import type { QueueStatus, ServerMessage } from '@scenewright/shared';
import { buildApp } from '../src/app.js';
import { isLoopbackHost } from '../src/http/host-guard.js';
import { runPairExtension } from '../src/pair-extension-cli.js';
import { pinExtension, pinnedExtensionId } from '../src/repositories/extension-pin-repository.js';
import { createQueueTestEnv, type QueueTestEnv } from './queue-helpers.js';

const PAIRED = 'a'.repeat(32);
const OTHER = 'b'.repeat(32);
const origin = (id: string) => `chrome-extension://${id}`;

describe('Host header guard (DNS rebinding)', () => {
  it('accepts only loopback names, and the configured port when there is one', () => {
    expect(isLoopbackHost('127.0.0.1:8787', 8787)).toBe(true);
    expect(isLoopbackHost('localhost:8787', 8787)).toBe(true);
    expect(isLoopbackHost('[::1]:8787', 8787)).toBe(true);
    expect(isLoopbackHost('LOCALHOST:8787', 8787)).toBe(true);
    expect(isLoopbackHost('127.0.0.1:9999', 8787)).toBe(false);
    expect(isLoopbackHost('localhost', 8787)).toBe(false);
    expect(isLoopbackHost('evil.example:8787', 8787)).toBe(false);
    expect(isLoopbackHost('127.0.0.1.evil.example:8787', 8787)).toBe(false);
    expect(isLoopbackHost(undefined, 8787)).toBe(false);
    expect(isLoopbackHost('localhost:80')).toBe(true);
  });

  it('refuses a rebound page that reaches /queue/resume, even with a valid body', async () => {
    const app = buildApp({ dbPath: ':memory:', port: 8787 });
    try {
      okJson(await app.inject({ method: 'POST', url: '/queue/pause', headers: { host: '127.0.0.1:8787' }, payload: { detail: 'Flow showed a captcha' } }));
      const rebound = await app.inject({
        method: 'POST',
        url: '/queue/resume',
        headers: { host: 'evil.example:8787', origin: 'http://evil.example:8787', 'content-type': 'application/json' },
        payload: { confirm: true },
      });
      expect(rebound.statusCode).toBe(421);
      const read = await app.inject({ method: 'GET', url: '/projects', headers: { host: 'evil.example:8787' } });
      expect(read.statusCode).toBe(421);
      const status = okJson<{ pause: { paused: boolean } }>(await app.inject({ method: 'GET', url: '/queue', headers: { host: 'localhost:8787' } }));
      expect(status.pause.paused).toBe(true);
      expect((await app.inject({ method: 'GET', url: '/health', headers: { host: '127.0.0.1:1234' } })).statusCode).toBe(421);
    } finally {
      await app.close();
    }
  });
});

describe('cross-origin writes', () => {
  let env: QueueTestEnv | null = null;
  afterEach(async () => {
    await env?.cleanup();
    env = null;
  });

  it('refuses state changes from another origin, body or not, and allows same-origin and non-browser calls', async () => {
    env = await createQueueTestEnv();
    const pause = (headers: Record<string, string>) => env!.app.inject({ method: 'POST', url: '/queue/pause', headers });
    expect((await pause({ origin: 'https://evil.example' })).statusCode).toBe(403);
    expect((await pause({ origin: 'http://localhost:5173' })).statusCode).toBe(403);
    expect((await pause({ origin: 'null' })).statusCode).toBe(403);
    // A pinned id refuses other extensions; without a pin any extension may write.
    pinExtension(env.app.db, PAIRED);
    expect((await pause({ origin: origin(OTHER) })).statusCode).toBe(403);
    expect((await env.app.inject({ method: 'POST', url: '/selfcheck', headers: { origin: 'https://evil.example' } })).statusCode).toBe(403);
    expect(okJson<{ pause: { paused: boolean } }>(await env.app.inject({ method: 'GET', url: '/queue' })).pause.paused).toBe(false);

    // The dashboard served by this server is same-origin; the CLI sends no Origin.
    expect((await pause({ origin: 'http://localhost:80' })).statusCode).toBe(200);
    expect((await pause({})).statusCode).toBe(200);
    // Reads stay open to any origin (no CORS header is added, so a page cannot read the answer).
    const read = await env.app.inject({ method: 'GET', url: '/queue', headers: { origin: 'https://evil.example' } });
    expect(read.statusCode).toBe(200);
    expect(read.headers['access-control-allow-origin']).toBeUndefined();
  });
});

describe('extension pairing', () => {
  let env: QueueTestEnv | null = null;
  const sockets: WebSocket[] = [];
  afterEach(async () => {
    for (const socket of sockets.splice(0)) socket.terminate();
    await env?.cleanup();
    env = null;
    delete process.env.SCENEWRIGHT_EXTENSION_ID;
  });

  async function listen(): Promise<string> {
    env = await createQueueTestEnv();
    await env.app.listen({ host: '127.0.0.1', port: 0 });
    const address = env.app.server.address();
    if (!address || typeof address === 'string') throw new Error('no address');
    return `ws://127.0.0.1:${address.port}/ws/extension`;
  }

  function refusedStatus(url: string, options: WebSocket.ClientOptions): Promise<number> {
    const socket = new WebSocket(url, options);
    sockets.push(socket);
    return new Promise((resolve) => {
      socket.once('unexpected-response', (req, res) => {
        resolve(res.statusCode ?? 0);
        req.destroy();
      });
      socket.once('open', () => resolve(101));
      socket.once('error', () => resolve(-1));
    });
  }

  async function open(url: string, id: string): Promise<{ socket: WebSocket; closed: Promise<{ code: number; reason: string }> }> {
    const socket = new WebSocket(url, { origin: origin(id) });
    sockets.push(socket);
    const closed = new Promise<{ code: number; reason: string }>((resolve) => {
      socket.once('close', (code, reason) => resolve({ code, reason: reason.toString() }));
    });
    const welcome = new Promise<ServerMessage>((resolve, reject) => {
      socket.once('message', (data: Buffer) => resolve(JSON.parse(data.toString()) as ServerMessage));
      socket.once('error', reject);
    });
    await new Promise<void>((resolve, reject) => {
      socket.once('open', () => resolve());
      socket.once('error', reject);
    });
    socket.send(JSON.stringify({ type: 'hello', extension_version: '0.1.0', flow_tab_url: null }));
    expect(await welcome).toMatchObject({ type: 'welcome' });
    return { socket, closed };
  }

  async function queueStatus(): Promise<QueueStatus> {
    return okJson<QueueStatus>(await env!.app.inject({ method: 'GET', url: '/queue' }));
  }

  it('lets an extension pair itself when none is pinned', async () => {
    const url = await listen();
    await open(url, PAIRED);
    await vi.waitFor(async () => expect((await queueStatus()).extension_connected).toBe(true));
    expect(pinnedExtensionId(env!.app.db, {})).toBeNull();

    const out: string[] = [];
    expect(runPairExtension([], { db: env!.app.db, env: {}, out: (l) => out.push(l), err: (l) => out.push(l) })).toBe(0);
    expect(out[0]).toContain('pairs itself');
  });

  it('refuses a second extension while one is connected and reports the conflict until the first leaves', async () => {
    const url = await listen();
    const first = await open(url, PAIRED);
    await vi.waitFor(async () => expect((await queueStatus()).extension_connected).toBe(true));
    expect((await queueStatus()).extension_conflict).toBeNull();

    expect(await refusedStatus(url, { origin: origin(OTHER) })).toBe(409);
    expect((await queueStatus()).extension_conflict).toMatchObject({ connected_id: PAIRED, refused_id: OTHER });
    const pairing = (id: string) => env!.app.inject({ method: 'GET', url: `/extension/pairing?id=${id}` });
    expect(okJson(await pairing(OTHER))).toEqual({ paired: true, trusted: true, connected_elsewhere: true });
    expect(okJson(await pairing(PAIRED))).toEqual({ paired: true, trusted: true, connected_elsewhere: false });

    // The user turns the first one off: the conflict ends and the other one may connect.
    first.socket.close();
    await vi.waitFor(async () => expect((await queueStatus()).extension_conflict).toBeNull());
    await open(url, OTHER);
    await vi.waitFor(async () => expect((await queueStatus()).extension_connected).toBe(true));
  });

  it('tells an extension whether a pin accepts it, without recording the id', async () => {
    env = await createQueueTestEnv();
    const status = (id: string) => env!.app.inject({ method: 'GET', url: `/extension/pairing?id=${id}` });
    expect(okJson(await status(PAIRED))).toEqual({ paired: true, trusted: true, connected_elsewhere: false });
    pinExtension(env.app.db, PAIRED);
    expect(okJson(await status(PAIRED))).toEqual({ paired: true, trusted: true, connected_elsewhere: false });
    expect(okJson(await status(OTHER))).toEqual({ paired: true, trusted: false, connected_elsewhere: false });
    expect((await status('nope')).statusCode).toBe(400);
  });

  it('refuses web pages, extensions other than a pinned one, and foreign Host headers', async () => {
    const url = await listen();
    pinExtension(env!.app.db, PAIRED);
    expect(await refusedStatus(url, { origin: 'https://evil.example' })).toBe(403);
    expect(await refusedStatus(url, { origin: origin(OTHER) })).toBe(403);
    const port = new URL(url).port;
    expect(await refusedStatus(url, { origin: origin(PAIRED), headers: { host: `evil.example:${port}` } })).toBe(421);
  });

  it('uses SCENEWRIGHT_EXTENSION_ID over the stored pairing', async () => {
    const url = await listen();
    pinExtension(env!.app.db, PAIRED);
    process.env.SCENEWRIGHT_EXTENSION_ID = OTHER;
    expect(await refusedStatus(url, { origin: origin(PAIRED) })).toBe(403);
    await open(url, OTHER);
  });

  it('closes the previous connection cleanly when the paired extension reconnects', async () => {
    const url = await listen();
    pinExtension(env!.app.db, PAIRED);
    const first = await open(url, PAIRED);
    await open(url, PAIRED);
    expect(await first.closed).toEqual({ code: 4000, reason: 'replaced by a newer connection from the same extension' });
  });
});

function okJson<T = unknown>(response: { statusCode: number; body: string }): T {
  if (response.statusCode !== 200) throw new Error(`Expected HTTP 200, got ${response.statusCode}: ${response.body}`);
  return JSON.parse(response.body) as T;
}
