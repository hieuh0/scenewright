/**
 * Base URL of the Scenewright API.
 *
 * - `VITE_API_BASE` wins when set at build or dev time.
 * - The Vite dev server (127.0.0.1:5173 or localhost:5173) talks to the API directly on
 *   127.0.0.1:8787; the server allows that origin through CORS only when it
 *   runs with SCENEWRIGHT_DASHBOARD_DEV=1.
 * - A production build is served by the API server itself under /dashboard/,
 *   so it calls the same origin.
 */
export const API_BASE: string = resolveApiBase();

function resolveApiBase(): string {
  const configured: unknown = import.meta.env.VITE_API_BASE;
  if (typeof configured === 'string' && configured !== '') return configured.replace(/\/+$/, '');
  return import.meta.env.DEV ? 'http://127.0.0.1:8787' : '';
}

/** A non-2xx answer from the API. `message` is the server's `error` text when it sent one. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export function apiUrl(path: string): string {
  return `${API_BASE}${path}`;
}

async function readError(res: Response): Promise<ApiError> {
  const text = await res.text().catch(() => '');
  try {
    const body = JSON.parse(text) as { error?: unknown; details?: unknown };
    if (typeof body.error === 'string') return new ApiError(res.status, body.error, body.details);
  } catch {
    // Not JSON: fall back to the raw body below.
  }
  return new ApiError(res.status, text || res.statusText || `HTTP ${res.status}`);
}

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

/** Call the API and parse its JSON answer. Throws `ApiError` on a non-2xx status. */
export async function request<T>(method: Method, path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  const init: RequestInit = { method };
  if (body !== undefined) {
    init.headers = { 'Content-Type': 'application/json' };
    init.body = JSON.stringify(body);
  }
  if (signal) init.signal = signal;
  const res = await fetch(apiUrl(path), init);
  if (!res.ok) throw await readError(res);
  return (await res.json()) as T;
}

/** POST a file as the raw request body (image uploads) and parse the JSON answer. Throws `ApiError` on a non-2xx status. */
export async function sendFile<T>(path: string, file: Blob): Promise<T> {
  const res = await fetch(apiUrl(path), { method: 'POST', headers: { 'Content-Type': file.type }, body: file });
  if (!res.ok) throw await readError(res);
  return (await res.json()) as T;
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
