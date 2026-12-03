import { checkExtensionOrigin } from '../repositories/extension-pin-repository.js';
import type { RouteModule } from '../routes/route-module.js';

/** The dashboard's Vite dev server (`pnpm --filter @scenewright/dashboard dev`), opened by IP or by name. */
export const DEV_DASHBOARD_ORIGINS = ['http://127.0.0.1:5173', 'http://localhost:5173'] as const;

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * Origins other than the server's own that may call the API from a browser.
 * Empty by default: the built dashboard is served by this server under
 * /dashboard/ and is same-origin. Each entry is an explicit opt-in:
 * `SCENEWRIGHT_DASHBOARD_DEV=1` adds the Vite dev server (127.0.0.1:5173 and localhost:5173),
 * `SCENEWRIGHT_DASHBOARD_ORIGINS` (comma separated) adds the origins it lists.
 */
export function allowedOrigins(env: Record<string, string | undefined> = process.env): Set<string> {
  const origins = new Set<string>();
  for (const origin of (env.SCENEWRIGHT_DASHBOARD_ORIGINS ?? '').split(',')) {
    const trimmed = origin.trim().replace(/\/+$/, '');
    if (trimmed) origins.add(trimmed);
  }
  if (env.SCENEWRIGHT_DASHBOARD_DEV === '1') for (const origin of DEV_DASHBOARD_ORIGINS) origins.add(origin);
  return origins;
}

/**
 * CORS for the opted-in origins, and a same-origin rule for every request
 * that changes state: a browser request (it carries `Origin`) from any other
 * origin is refused before it reaches a route, body or not. The paired
 * extension may post its self-check results. Requests without `Origin`
 * (the CLI, curl) are not browser cross-site requests and pass.
 */
export const dashboardCors: RouteModule = (app) => {
  const origins = allowedOrigins();
  app.addHook('onRequest', (request, reply, done) => {
    const origin = request.headers.origin;
    if (origin === undefined) {
      done();
      return;
    }
    if (origins.has(origin)) {
      reply.header('Access-Control-Allow-Origin', origin).header('Vary', 'Origin');
      if (request.method === 'OPTIONS') {
        void reply
          .code(204)
          .header('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS')
          .header('Access-Control-Allow-Headers', 'Content-Type, Range')
          .header('Access-Control-Max-Age', '600')
          .send();
        return;
      }
      done();
      return;
    }
    const sameOrigin = origin.toLowerCase() === `http://${request.headers.host ?? ''}`.toLowerCase();
    if (SAFE_METHODS.has(request.method) || sameOrigin || checkExtensionOrigin(app.db, origin).ok) {
      done();
      return;
    }
    request.log.warn({ origin, method: request.method, url: request.url }, 'refused a cross-origin write');
    void reply.code(403).send({ error: `Cross-origin request from ${origin} refused` });
  });
};
