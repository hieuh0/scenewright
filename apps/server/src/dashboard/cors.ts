import type { RouteModule } from '../routes/route-module.js';

const DEFAULT_ORIGINS = ['http://127.0.0.1:5173', 'http://localhost:5173'];

/**
 * Origins allowed to call the API from a browser: the dashboard's Vite dev
 * server by default. `SCENEWRIGHT_DASHBOARD_ORIGINS` (comma separated)
 * replaces the list. The built dashboard is served by this server itself and
 * needs no CORS.
 */
export function allowedOrigins(raw = process.env.SCENEWRIGHT_DASHBOARD_ORIGINS): Set<string> {
  if (raw === undefined || raw.trim() === '') return new Set(DEFAULT_ORIGINS);
  return new Set(raw.split(',').map((origin) => origin.trim().replace(/\/+$/, '')).filter(Boolean));
}

export const dashboardCors: RouteModule = (app) => {
  const origins = allowedOrigins();
  app.addHook('onRequest', (request, reply, done) => {
    const origin = request.headers.origin;
    if (!origin || !origins.has(origin)) {
      done();
      return;
    }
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
  });
};
