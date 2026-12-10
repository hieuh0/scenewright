import { z } from 'zod';
import { IdSchema, SelfCheckResultBodySchema, SurveyOpenSchema } from '@scenewright/shared';
import { HttpError, notFound, parseInput } from '../http/errors.js';
import { getFlowProjectId } from '../repositories/flow-asset-repository.js';
import { checkExtensionOrigin } from '../repositories/extension-pin-repository.js';
import { getProject } from '../repositories/project-repository.js';
import { getActiveProject } from '../services/active-project.js';
import { SelfCheckError, SelfCheckStore } from '../selfcheck/self-check-store.js';
import type { RouteModule } from './route-module.js';

const RequestBodySchema = z.strictObject({ project_id: IdSchema.optional(), open: SurveyOpenSchema.default([]) });
const NextQuerySchema = z.strictObject({ wait_s: z.coerce.number().int().min(0).max(30).default(25) });
const ResultParamsSchema = z.object({ id: z.string().regex(/^[\w-]{1,128}$/) });

function flowProjectUrl(flowProjectId: string | undefined): string | null {
  return flowProjectId ? `https://flow.google.com/project/${flowProjectId}` : null;
}

/**
 * Selector self-check. A person asks for it (`POST /selfcheck` or
 * `scenewright selfcheck`); the extension, which long-polls
 * `GET /selfcheck/next`, checks the Flow tab's controls by DOM lookup only
 * (no clicks, no debugger) and posts the report back. A survey (`open`) first
 * presses the named tabs or panels so their contents can be read; it never
 * presses anything that makes, changes or removes content.
 */
export const selfCheckRoutes: RouteModule = (app) => {
  const store = new SelfCheckStore();
  app.addHook('preClose', (done) => {
    store.close();
    done();
  });

  app.post('/selfcheck', (request, reply) => {
    const { project_id, open } = parseInput(RequestBodySchema, request.body);
    let projectId: string | null = project_id ?? null;
    if (projectId && !getProject(app.db, projectId)) throw notFound('Project');
    projectId ??= getActiveProject(app.db).project_id;
    if (!app.queue.status().extension_connected) {
      throw new HttpError(409, 'The Scenewright extension is not connected: open Chrome with the extension enabled, then try again');
    }
    const record = store.request(projectId ? flowProjectUrl(getFlowProjectId(app.db, projectId)) : null, open);
    return reply.code(202).send(record);
  });

  app.get('/selfcheck', () => {
    const record = store.latest();
    if (!record) throw new HttpError(404, 'No self-check has been requested yet');
    return record;
  });

  /** Long poll for the extension: the pending request, or 204 after `wait_s`. Read-only. */
  app.get('/selfcheck/next', async (request, reply) => {
    const { wait_s } = parseInput(NextQuerySchema, request.query);
    // A poll whose connection closed (an extension reload, a stopped worker)
    // gives its waiting place back at once instead of after `wait_s`.
    const gone = new AbortController();
    reply.raw.once('close', () => gone.abort());
    const record = await store.next(wait_s * 1000, gone.signal);
    if (!record) return reply.code(204).send();
    return { id: record.id, flow_project_url: record.flow_project_url, open: record.open, requested_at: record.requested_at };
  });

  /** Only the paired extension may answer (web pages or other extensions could otherwise forge a pass). */
  app.post('/selfcheck/:id/result', (request) => {
    const check = checkExtensionOrigin(app.db, request.headers.origin);
    if (!check.ok) throw new HttpError(403, `Only the paired Scenewright extension may post self-check results: ${check.reason}`);
    const { id } = parseInput(ResultParamsSchema, request.params);
    const body = parseInput(SelfCheckResultBodySchema, request.body);
    try {
      return store.complete(id, body);
    } catch (error) {
      if (error instanceof SelfCheckError) throw new HttpError(error.statusCode, error.message);
      throw error;
    }
  });
};
