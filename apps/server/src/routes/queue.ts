import { randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { join } from 'node:path';
import fastifyWebsocket from '@fastify/websocket';
import { z } from 'zod';
import {
  DriverSchema,
  JobListQuerySchema,
  QueueConfigUpdateSchema,
  QueuePauseRequestSchema,
  QueueResumeRequestSchema,
} from '@scenewright/shared';
import { HttpError, notFound, parseInput } from '../http/errors.js';
import { idParam } from '../http/params.js';
import { getAgentBatch, listAgentBatches } from '../repositories/agent-batch-repository.js';
import { getQueueJob, insertQueueJob, listQueueJobs } from '../repositories/queue-job-repository.js';
import { updateQueueConfig } from '../repositories/queue-state-repository.js';
import { QueueCoordinator, type ExtensionConnection } from '../queue/coordinator.js';
import { parseJobExtra } from '../queue/job-extra.js';
import type { RouteModule } from './route-module.js';

declare module 'fastify' {
  interface FastifyInstance {
    queue: QueueCoordinator;
  }
}

const EXTENSION_ORIGIN = /^chrome-extension:\/\/([a-p]{32})$/;
const MAX_MESSAGE_BYTES = 1024 * 1024;

/**
 * Only the Scenewright extension may open the queue socket. Browsers always
 * send an Origin on WebSocket upgrades, so web pages (which could otherwise
 * reach 127.0.0.1) are refused. SCENEWRIGHT_EXTENSION_ID pins one extension.
 */
export function isAllowedExtensionOrigin(origin: string | undefined, pinnedId = process.env.SCENEWRIGHT_EXTENSION_ID): boolean {
  const match = origin ? EXTENSION_ORIGIN.exec(origin) : null;
  if (!match) return false;
  return !pinnedId || match[1] === pinnedId;
}

const RetryBodySchema = z.strictObject({ driver: DriverSchema.default('click') });

export const queueRoutes: RouteModule = (app) => {
  const port = process.env.SCENEWRIGHT_PORT || '8787';
  const queue = new QueueCoordinator(app.db, {
    outputRoot: process.env.SCENEWRIGHT_OUTPUT_DIR ?? join(process.cwd(), 'output'),
    serverBaseUrl: `http://127.0.0.1:${port}`,
    log: app.log,
  });
  app.decorate('queue', queue);
  app.addHook('onClose', () => queue.close());

  app.get('/queue', () => queue.status());

  app.post('/queue/pause', async (request) => {
    const { detail } = parseInput(QueuePauseRequestSchema, request.body);
    return { pause: await queue.pauseByUser(detail ?? null) };
  });

  /** Resume after a pause. Requires `{ "confirm": true }`: only a person resumes the queue. */
  app.post('/queue/resume', async (request) => {
    parseInput(QueueResumeRequestSchema, request.body);
    return { pause: await queue.resume() };
  });

  app.get('/queue/config', () => queue.status().config);

  app.patch('/queue/config', (request) => {
    const patch = parseInput(QueueConfigUpdateSchema, request.body);
    try {
      const config = updateQueueConfig(app.db, patch);
      queue.kick();
      return config;
    } catch (error) {
      throw new HttpError(400, (error as Error).message);
    }
  });

  app.get('/jobs', (request) => {
    const query = parseInput(JobListQuerySchema, request.query);
    return listQueueJobs(app.db, { status: query.status, project_id: query.project_id, limit: query.limit });
  });

  app.get('/jobs/:id', (request) => {
    const job = getQueueJob(app.db, idParam(request.params));
    if (!job) throw notFound('Job');
    return job;
  });

  app.post('/jobs/:id/cancel', async (request) => {
    const id = idParam(request.params);
    if (!getQueueJob(app.db, id)) throw notFound('Job');
    if (!(await queue.cancelJob(id))) {
      throw new HttpError(409, 'Job cannot be cancelled: it finished, or Flow may already have it (it will be reconciled)');
    }
    return getQueueJob(app.db, id);
  });

  /** A person decided to run a failed job again (the queue never retries on its own). */
  app.post('/jobs/:id/retry', (request, reply) => {
    const job = getQueueJob(app.db, idParam(request.params));
    if (!job) throw notFound('Job');
    if (job.status !== 'FAILED' && job.status !== 'CANCELLED') throw new HttpError(409, 'Only failed or cancelled jobs can be retried');
    const { driver } = parseInput(RetryBodySchema, request.body);
    const copy = insertQueueJob(app.db, {
      kind: job.kind,
      driver: job.kind === 'image' ? driver : 'click',
      prompt: job.prompt,
      orientation: job.orientation,
      project_id: job.project_id,
      request_id: job.request_id,
      retry_of: job.id,
      max_credits: job.max_credits,
      extra: job.extra ?? {},
    });
    if (job.request_id) app.db.prepare("UPDATE request SET status = 'PENDING', error_message = NULL WHERE id = ?").run(job.request_id);
    queue.kick();
    return reply.code(201).send(copy);
  });

  /** The local file of an upload job, fetched by the extension while the job runs. */
  app.get('/jobs/:id/upload-file', (request, reply) => {
    const job = getQueueJob(app.db, idParam(request.params));
    const upload = job ? parseJobExtra(job.extra)?.upload : null;
    if (!job || job.kind !== 'upload' || !upload) throw notFound('Upload job');
    if (job.status !== 'CLAIMED' && job.status !== 'RUNNING') throw new HttpError(409, 'Upload job is not running');
    return reply.type(upload.mime).send(createReadStream(upload.path));
  });

  app.get('/batches', () => listAgentBatches(app.db));

  app.get('/batches/:id', (request) => {
    const batch = getAgentBatch(app.db, idParam(request.params));
    if (!batch) throw notFound('Batch');
    return { ...batch, jobs: listQueueJobs(app.db, { batch_id: batch.id }) };
  });

  void app.register(fastifyWebsocket, {
    options: {
      maxPayload: MAX_MESSAGE_BYTES,
      verifyClient: (info: { origin: string }, done: (ok: boolean, code?: number, message?: string) => void) => {
        if (isAllowedExtensionOrigin(info.origin)) done(true);
        else done(false, 403, 'Only the Scenewright extension may connect');
      },
    },
  });
  void app.register((child, _opts, next) => {
    child.get('/ws/extension', { websocket: true }, (socket) => {
      const conn: ExtensionConnection = {
        id: `ext-${randomUUID()}`,
        send: (message) => socket.send(JSON.stringify(message)),
        close: (reason) => socket.close(4000, reason.slice(0, 120)),
      };
      queue.connect(conn);
      socket.on('message', (data: Buffer) => {
        let parsed: unknown;
        try {
          parsed = JSON.parse(data.toString('utf8'));
        } catch {
          app.log.warn('ignored a non-JSON extension message');
          return;
        }
        void queue.receive(conn, parsed);
      });
      socket.on('close', () => queue.disconnect(conn));
      socket.on('error', (error: Error) => app.log.warn({ err: error }, 'extension socket error'));
    });
    next();
  });
};
