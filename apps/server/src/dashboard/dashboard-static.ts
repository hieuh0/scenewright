import { existsSync, statSync } from 'node:fs';
import { resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { HttpError } from '../http/errors.js';
import type { RouteModule } from '../routes/route-module.js';
import { sendFile } from './file-response.js';

const STATIC_TYPES: Readonly<Record<string, string>> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.json': 'application/json',
  '.woff2': 'font/woff2',
};

/** apps/dashboard/dist, from both src/dashboard and dist/dashboard; `SCENEWRIGHT_DASHBOARD_DIR` overrides it. */
export function dashboardDir(): string {
  const override = process.env.SCENEWRIGHT_DASHBOARD_DIR;
  if (override) return resolve(override);
  return fileURLToPath(new URL('../../../dashboard/dist/', import.meta.url));
}

/** Resolve a URL path inside `root`, or null when it escapes the root. */
export function resolveInside(root: string, urlPath: string): string | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(urlPath);
  } catch {
    return null;
  }
  if (decoded.includes('\0')) return null;
  const full = resolve(root, `.${sep}${decoded}`);
  return full === root || full.startsWith(root.endsWith(sep) ? root : root + sep) ? full : null;
}

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

/**
 * Serve the built React dashboard at /dashboard/. Unknown paths fall back to
 * index.html so client-side routes survive a reload.
 */
export const dashboardStatic: RouteModule = (app) => {
  app.get('/', (_request, reply) => reply.redirect('/dashboard/'));
  app.get('/dashboard', (_request, reply) => reply.redirect('/dashboard/'));

  app.get('/dashboard/*', async (request, reply) => {
    const root = resolve(dashboardDir());
    const index = resolve(root, 'index.html');
    if (!existsSync(index)) {
      throw new HttpError(404, 'Dashboard is not built: run `pnpm --filter @scenewright/dashboard build`');
    }
    const rest = (request.params as { '*'?: string })['*'] ?? '';
    const target = rest === '' ? index : resolveInside(root, rest);
    if (target === null) throw new HttpError(404, 'Not found');
    if (isFile(target)) {
      // Hashed assets never change; index.html must always be revalidated.
      const cache = target.startsWith(resolve(root, 'assets') + sep) ? 'public, max-age=31536000, immutable' : 'no-cache';
      return sendFile(request, reply, target, STATIC_TYPES, cache);
    }
    if (/\.[a-z0-9]+$/i.test(rest)) throw new HttpError(404, 'Not found');
    return sendFile(request, reply, index, STATIC_TYPES);
  });
};
