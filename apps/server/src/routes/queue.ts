import { randomUUID } from 'node:crypto';
import { createReadStream, unwatchFile, watchFile } from 'node:fs';
import fastifyWebsocket from '@fastify/websocket';
import { z } from 'zod';
import {
  DriverSchema,
  JobListQuerySchema,
  QueueConfigUpdateSchema,
  QueuePauseRequestSchema,
  QueueResumeRequestSchema,
} from '@scenewright/shared';
import { outputRoot } from '../config/paths.js';
import { HttpError, notFound, parseInput } from '../http/errors.js';
import { idParam } from '../http/params.js';
import { getAgentBatch, listAgentBatches, reopenSentBatch } from '../repositories/agent-batch-repository.js';
import { getQueueJob, insertQueueJob, listQueueJobs, reopenSubmittedJob } from '../repositories/queue-job-repository.js';
import { checkExtensionOrigin, conflictReason, extensionIdOf, isExtensionId, pairingStatus } from '../repositories/extension-pin-repository.js';
import { updateQueueConfig } from '../repositories/queue-state-repository.js';
import { QueueCoordinator, type ExtensionConnection } from '../queue/coordinator.js';
import { extensionBuildFile, extensionBuildReader } from '../queue/extension-build.js';
import { parseJobExtra } from '../queue/job-extra.js';
import type { RouteModule } from './route-module.js';

declare module 'fastify' {
  interface FastifyInstance {
    queue: QueueCoordinator;
  }
}

const MAX_MESSAGE_BYTES = 1024 * 1024;

const RetryBodySchema = z.strictObject({ driver: DriverSchema.default('click') });
/** `GET /jobs/:id/upload-file`: no slot for an upload job, the picture's slot for a character job. */
const UploadFileSlotSchema = z.strictObject({ slot: z.enum(['portrait', 'body']).optional() });
const PairingQuerySchema = z.strictObject({ id: z.string().refine(isExtensionId, 'Not a Chrome extension id (32 letters a-p)') });

export const queueRoutes: RouteModule = (app) => {
  const port = process.env.SCENEWRIGHT_PORT || '8787';
  const queue = new QueueCoordinator(app.db, {
    outputRoot: outputRoot(),
    serverBaseUrl: `http://127.0.0.1:${port}`,
    log: app.log,
    extensionBuild: extensionBuildReader(),
  });
  app.decorate('queue', queue);
  // A rebuilt extension is offered to the connected one between units.
  const buildFile = extensionBuildFile();
  const onBuild = () => queue.kick();
  watchFile(buildFile, { interval: 3000 }, onBuild);
  app.addHook('onClose', () => {
    unwatchFile(buildFile, onBuild);
    queue.close();
  });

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
    if (job.kind === 'flow_project') {
      // A retry would skip the link check and could make a second Flow project.
      throw new HttpError(409, `Flow project jobs are not retried; queue a new one with POST /projects/${job.project_id}/flow-project (it refuses when the project is already linked)`);
    }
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

  /**
   * A person decided to look on Flow for a failed job that was already
   * submitted, instead of generating it again: it is reconciled, never resent.
   * A job sent in a Flow Agent batch is reconciled through its batch.
   */
  app.post('/jobs/:id/reconcile', (request, reply) => {
    const job = getQueueJob(app.db, idParam(request.params));
    if (!job) throw notFound('Job');
    if (job.batch_id) throw new HttpError(409, `Reconcile its batch: POST /batches/${job.batch_id}/reconcile`);
    if (!reopenSubmittedJob(app.db, job.id)) throw new HttpError(409, 'Only a failed job that reached Flow (submit intent recorded) can be reconciled; use retry otherwise');
    queue.kick();
    return reply.code(202).send(getQueueJob(app.db, job.id));
  });

  /**
   * The local file of a running upload job, or with `?slot=portrait|body` a
   * character job's picture, fetched by the extension while the job runs.
   */
  app.get('/jobs/:id/upload-file', (request, reply) => {
    const job = getQueueJob(app.db, idParam(request.params));
    const { slot } = parseInput(UploadFileSlotSchema, request.query);
    const extra = job ? parseJobExtra(job.extra) : null;
    const file =
      job?.kind === 'upload' && !slot
        ? extra?.upload
        : job?.kind === 'character' && slot
          ? extra?.character?.[slot === 'portrait' ? 'portrait_file' : 'body_file']
          : null;
    if (!job || !file) throw notFound('Upload file');
    if (job.status !== 'CLAIMED' && job.status !== 'RUNNING') throw new HttpError(409, 'The job is not running');
    return reply.type(file.mime).send(createReadStream(file.path));
  });

  app.get('/batches', () => listAgentBatches(app.db));

  app.get('/batches/:id', (request) => {
    const batch = getAgentBatch(app.db, idParam(request.params));
    if (!batch) throw notFound('Batch');
    return { ...batch, jobs: listQueueJobs(app.db, { batch_id: batch.id }) };
  });

  /** Look on Flow for what a sent batch made, instead of sending it again (see the job route). */
  app.post('/batches/:id/reconcile', (request, reply) => {
    const batch = getAgentBatch(app.db, idParam(request.params));
    if (!batch) throw notFound('Batch');
    const reopened = reopenSentBatch(app.db, batch.id);
    if (reopened === null) throw new HttpError(409, 'Only a finished batch whose message reached Flow (send intent recorded) can be reconciled');
    queue.kick();
    return reply.code(202).send({ ...getAgentBatch(app.db, batch.id), jobs: listQueueJobs(app.db, { batch_id: batch.id }), reopened_jobs: reopened });
  });

  /**
   * Whether the server accepts the extension with this id. A browser cannot read
   * why a WebSocket upgrade was refused, so the extension asks here after a
   * failed connect, to tell "not paired" and "another extension is connected"
   * apart from "server down". The answer carries no secret and nothing is
   * recorded: the id in the query is not proof.
   */
  app.get('/extension/pairing', (request) => {
    const { id } = parseInput(PairingQuerySchema, request.query);
    return pairingStatus(app.db, id, queue.connectedExtensionId());
  });

  void app.register(fastifyWebsocket, {
    options: {
      maxPayload: MAX_MESSAGE_BYTES,
      // Only an extension may open the queue socket: browsers always send an
      // Origin on WebSocket upgrades, so web pages are refused. Without a pinned
      // id any extension pairs itself, but only one at a time: a second one is
      // refused and reported in GET /queue so the user turns one of them off.
      verifyClient: (info: { origin: string }, done: (ok: boolean, code?: number, message?: string) => void) => {
        const check = checkExtensionOrigin(app.db, info.origin);
        if (!check.ok) {
          app.log.warn({ origin: info.origin }, `refused an extension socket: ${check.reason}`);
          done(false, 403, check.reason);
          return;
        }
        const connected = queue.connectedExtensionId();
        if (connected && connected !== check.id) {
          queue.noteConflict(check.id);
          done(false, 409, conflictReason(connected));
          return;
        }
        done(true);
      },
    },
  });
  void app.register((child, _opts, next) => {
    child.get('/ws/extension', { websocket: true }, (socket, request) => {
      const extensionId = extensionIdOf(request.headers.origin);
      const conn: ExtensionConnection = {
        id: `ext-${randomUUID()}`,
        ...(extensionId ? { extension_id: extensionId } : {}),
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
