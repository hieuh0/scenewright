import { describe, expect, it, vi } from 'vitest';
import { UNREACHABLE, disconnectBadge } from '../src/background/pairing-hint.js';

const BASE = 'http://127.0.0.1:8787';
const ID = 'a'.repeat(32);

function answering(response: Response | Error) {
  const fn = vi.fn((_url: string) => (response instanceof Error ? Promise.reject(response) : Promise.resolve(response)));
  return { fn, fetch: fn as unknown as typeof fetch };
}

const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });

describe('disconnect badge', () => {
  it('asks the server about this extension id and says how to pair when it is not paired', async () => {
    const { fn, fetch } = answering(json({ paired: false, trusted: false }));
    const badge = await disconnectBadge({ baseUrl: BASE, extensionId: ID, fetch });
    expect(fn.mock.calls[0]?.[0]).toBe(`${BASE}/extension/pairing?id=${ID}`);
    expect(badge.text).toBe('PAIR');
    expect(badge.state).toBe('unpaired');
    expect(badge.title).toBe(`Scenewright extension not paired — run scenewright pair-extension ${ID}`);
  });

  it('says when the server trusts another extension', async () => {
    const badge = await disconnectBadge({ baseUrl: BASE, extensionId: ID, fetch: answering(json({ paired: true, trusted: false })).fetch });
    expect(badge.text).toBe('PAIR');
    expect(badge.state).toBe('paired_elsewhere');
    expect(badge.title).toContain('paired with another extension');
    expect(badge.title).toContain(`scenewright pair-extension ${ID}`);
  });

  it('says when another extension holds the server, so the user turns one off', async () => {
    const answer = json({ paired: true, trusted: true, connected_elsewhere: true });
    const badge = await disconnectBadge({ baseUrl: BASE, extensionId: ID, fetch: answering(answer).fetch });
    expect(badge.text).toBe('2X');
    expect(badge.state).toBe('duplicate');
    expect(badge.title).toContain('chrome://extensions');
  });

  it('reports an unreachable server when the probe fails or answers oddly', async () => {
    expect(await disconnectBadge({ baseUrl: BASE, extensionId: ID, fetch: answering(new TypeError('Failed to fetch')).fetch })).toEqual(UNREACHABLE);
    expect(await disconnectBadge({ baseUrl: BASE, extensionId: ID, fetch: answering(json({ error: 'x' }, 404)).fetch })).toEqual(UNREACHABLE);
    expect(await disconnectBadge({ baseUrl: BASE, extensionId: ID, fetch: answering(json({ paired: 'yes' })).fetch })).toEqual(UNREACHABLE);
  });

  it('does not blame pairing when this extension is the trusted one', async () => {
    const badge = await disconnectBadge({ baseUrl: BASE, extensionId: ID, fetch: answering(json({ paired: true, trusted: true })).fetch });
    expect(badge.text).toBe('OFF');
    expect(badge.state).toBe('reconnecting');
    expect(badge.title).not.toContain('pair');
  });
});
