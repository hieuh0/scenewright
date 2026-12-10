import { z } from 'zod';
import { HttpError, notFound, parseInput } from '../http/errors.js';
import { idParam } from '../http/params.js';
import { MEDIA_TYPES, sendFile } from '../dashboard/file-response.js';
import { getFlowProjectId } from '../repositories/flow-asset-repository.js';
import { getProject } from '../repositories/project-repository.js';
import {
  VoicePreviewRequestSchema,
  listFlowVoices,
  queueVoicePreview,
  queueVoiceRefresh,
  voicePreviewPath,
} from '../pipelines/voice-pipeline.js';
import type { RouteModule } from './route-module.js';

const PreviewParamsSchema = z.object({ key: z.string().regex(/^[0-9a-f]{24}$/, 'expected a preview key') });

/**
 * Flow's character voices: the list (with Flow's stock sample of each) and
 * previews of a voice speaking a line, which the extension has Flow play.
 */
export const voiceRoutes: RouteModule = (app) => {
  /** A project whose Flow project the extension can open: the picker that lists voices lives there. */
  const linkedProject = (params: unknown) => {
    const project = getProject(app.db, idParam(params));
    if (!project) throw notFound('Project');
    if (!getFlowProjectId(app.db, project.id)) throw new HttpError(409, 'Link the project to a Flow project first (POST or PUT /projects/<id>/flow-project)');
    return project;
  };

  app.get('/flow-voices', () => listFlowVoices(app.db));

  app.post('/projects/:id/flow-voices/refresh', (request, reply) => {
    const job = queueVoiceRefresh(app.db, linkedProject(request.params));
    app.queue.kick();
    return reply.code(202).send(job);
  });

  /** 200 with the cached preview's URL, or 202 with the job that makes it. */
  app.post('/projects/:id/flow-voices/preview', (request, reply) => {
    const project = linkedProject(request.params);
    const outcome = queueVoicePreview(app.db, project, parseInput(VoicePreviewRequestSchema, request.body));
    if (outcome.status === 'ready') return reply.code(200).send(outcome);
    app.queue.kick();
    return reply.code(202).send(outcome);
  });

  app.get('/flow-voices/previews/:key', async (request, reply) => {
    const { key } = parseInput(PreviewParamsSchema, request.params);
    const path = voicePreviewPath(key);
    if (!path) throw notFound('Voice preview');
    return sendFile(request, reply, path, MEDIA_TYPES);
  });
};
