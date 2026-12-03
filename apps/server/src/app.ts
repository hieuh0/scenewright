import BetterSqlite3 from 'better-sqlite3';
import Fastify from 'fastify';
import type { FastifyError, FastifyInstance, FastifyServerOptions } from 'fastify';
import { openDatabase, type Database } from './db/database.js';
import { HttpError } from './http/errors.js';
import { registerHostGuard } from './http/host-guard.js';
import { routeModules, type RouteModule } from './routes/index.js';

declare module 'fastify' {
  interface FastifyInstance {
    db: Database;
  }
}

export interface BuildAppOptions {
  /** SQLite file path, or ":memory:" for an ephemeral database. */
  dbPath: string;
  logger?: FastifyServerOptions['logger'];
  /** Route modules registered after the built-in ones. */
  extraRoutes?: readonly RouteModule[];
  /**
   * The port the server listens on. Requests must name it in their Host
   * header (DNS-rebinding guard); omit it only for in-process use, where the
   * hostname alone is checked.
   */
  port?: number;
}

export type { RouteModule } from './routes/index.js';

interface ErrorBody {
  error: string;
  details?: unknown;
}

function toErrorResponse(error: FastifyError | Error): { status: number; body: ErrorBody } {
  if (error instanceof HttpError) {
    return { status: error.statusCode, body: { error: error.message, details: error.details } };
  }
  if (error instanceof BetterSqlite3.SqliteError && error.code.startsWith('SQLITE_CONSTRAINT')) {
    return { status: 409, body: { error: 'Constraint violation', details: error.message } };
  }
  const status = 'statusCode' in error && typeof error.statusCode === 'number' ? error.statusCode : 500;
  if (status >= 400 && status < 500) {
    return { status, body: { error: error.message } };
  }
  return { status: 500, body: { error: 'Internal server error' } };
}

/** Create the HTTP app with its database. The database closes with the app. */
export function buildApp(options: BuildAppOptions): FastifyInstance {
  const db = openDatabase(options.dbPath);
  const app = Fastify({ logger: options.logger ?? false });
  app.decorate('db', db);
  app.addHook('onClose', () => {
    db.close();
  });

  registerHostGuard(app, options.port);

  app.setErrorHandler((error: FastifyError, request, reply) => {
    const { status, body } = toErrorResponse(error);
    if (status >= 500) request.log.error({ err: error }, 'request failed');
    return reply.code(status).send(body);
  });

  for (const register of [...routeModules, ...(options.extraRoutes ?? [])]) {
    register(app);
  }
  return app;
}
