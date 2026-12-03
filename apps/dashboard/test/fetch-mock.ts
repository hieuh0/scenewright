import { vi } from 'vitest';
import { API_BASE } from '../src/api/client';

export interface RecordedCall {
  method: string;
  /** Path with query, without the API base. */
  path: string;
  body: unknown;
}

/** Returns a JSON body, or `{ status, body }` for another status. */
type Handler = (call: RecordedCall) => unknown;

/**
 * Replace global fetch with a route table keyed by "METHOD /path" (query
 * stripped). A handler returns a body, or `{ status, body }` for non-200s.
 * Unknown routes go to `fallback`, else answer 404 like the server does.
 */
export function mockApi(routes: Record<string, Handler>, fallback?: Handler) {
  const calls: RecordedCall[] = [];
  const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const path = url.startsWith(API_BASE) ? url.slice(API_BASE.length) : url;
    const method = (init?.method ?? 'GET').toUpperCase();
    const body: unknown = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
    const call = { method, path, body };
    calls.push(call);
    const handler = routes[`${method} ${path.split('?')[0] ?? path}`] ?? fallback;
    let status = 200;
    let payload: unknown = { error: 'Not found' };
    if (!handler) status = 404;
    else {
      const out = handler(call);
      if (out && typeof out === 'object' && 'status' in out && 'body' in out) {
        status = (out as { status: number }).status;
        payload = (out as { body: unknown }).body;
      } else payload = out;
    }
    return Promise.resolve(new Response(JSON.stringify(payload), { status, headers: { 'Content-Type': 'application/json' } }));
  });
  vi.stubGlobal('fetch', fetchMock);
  return { calls, fetchMock };
}
