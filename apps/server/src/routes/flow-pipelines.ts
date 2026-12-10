import {
  DiscardFlowCharacterRequestSchema,
  FlowCharactersRequestSchema,
  queueDiscardFlowCharacter,
  characterFiles,
  queueFlowCharacters,
} from '../pipelines/character-pipeline.js';
import { listFlowCharacters } from '../repositories/flow-character-repository.js';
import { CreateFlowProjectRequestSchema, queueCreateFlowProject } from '../pipelines/flow-project-pipeline.js';
import { rm } from 'node:fs/promises';
import { basename } from 'node:path';
import { z } from 'zod';
import { FLOW_MEDIA_ID } from '@scenewright/shared';
import { HttpError, notFound, parseInput } from '../http/errors.js';
import { idParam } from '../http/params.js';
import { getFlowAsset, getFlowProjectId, listFlowAssets, refreshReferenceTitleFlags, setFlowAssetTitle, setFlowProjectId } from '../repositories/flow-asset-repository.js';
import { getProject } from '../repositories/project-repository.js';
import { getVideo } from '../repositories/video-repository.js';
import {
  ReferenceImagesRequestSchema,
  SceneImagesRequestSchema,
  UploadRequestSchema,
  queueReferenceImages,
  queueSceneImages,
  queueUpload,
} from '../pipelines/image-pipeline.js';
import { UPLOAD_FILE_MAX_BYTES, storeUploadedImage } from '../pipelines/local-image.js';
import { SceneVideosRequestSchema, queueSceneVideos, unsupported } from '../pipelines/video-pipeline.js';
import type { RouteModule } from './route-module.js';

const FlowProjectBodySchema = z.strictObject({ flow_project_id: z.string().regex(FLOW_MEDIA_ID, 'expected the uuid from flow.google.com/project/<uuid>') });
const AssetTitleBodySchema = z.strictObject({ title: z.string().trim().min(1).max(500) });

/** Image types `POST /projects/:id/uploads/file` takes as its raw body. */
const UPLOAD_FILE_TYPES = ['image/png', 'image/jpeg', 'image/webp'];

/** The query of `POST /projects/:id/uploads/file`: the JSON upload's fields, minus `path`. */
const UploadFileQuerySchema = z.strictObject({
  entity_id: z.string().optional(),
  scene_id: z.string().optional(),
  orientation: z.string().optional(),
  file_name: z.string().max(255).optional(),
});

/** The query of `POST /projects/:id/files`. */
const StoredFileQuerySchema = z.strictObject({ file_name: z.string().max(255).optional() });

/** Image and video generation through the Flow UI, plus the Flow asset mapping. */
export const flowPipelineRoutes: RouteModule = (app) => {
  const requireProject = (params: unknown) => {
    const project = getProject(app.db, idParam(params));
    if (!project) throw notFound('Project');
    return project;
  };

  app.get('/projects/:id/flow-project', (request) => {
    const project = requireProject(request.params);
    const id = getFlowProjectId(app.db, project.id) ?? null;
    return { flow_project_id: id, url: id ? `https://flow.google.com/project/${id}` : null };
  });

  app.put('/projects/:id/flow-project', (request) => {
    const project = requireProject(request.params);
    const { flow_project_id } = parseInput(FlowProjectBodySchema, request.body);
    setFlowProjectId(app.db, project.id, flow_project_id);
    app.queue.kick();
    return { flow_project_id, url: `https://flow.google.com/project/${flow_project_id}` };
  });

  /** Make a new Flow project in the Flow tab and link it (instead of PUT with one made by hand). */
  app.post('/projects/:id/flow-project', (request, reply) => {
    const project = requireProject(request.params);
    const job = queueCreateFlowProject(app.db, project, parseInput(CreateFlowProjectRequestSchema, request.body ?? {}));
    app.queue.kick();
    return reply.code(202).send(job);
  });

  app.get('/projects/:id/flow-assets', (request) => listFlowAssets(app.db, requireProject(request.params).id));

  /** Fix a title after renaming the asset in Flow (reference titles must be unique). */
  app.patch('/flow-assets/:id', (request) => {
    const asset = getFlowAsset(app.db, idParam(request.params));
    if (!asset) throw notFound('Flow asset');
    const { title } = parseInput(AssetTitleBodySchema, request.body);
    setFlowAssetTitle(app.db, asset.id, title);
    refreshReferenceTitleFlags(app.db, asset.project_id);
    return getFlowAsset(app.db, asset.id);
  });

  app.post('/projects/:id/reference-images', (request, reply) => {
    const project = requireProject(request.params);
    const result = queueReferenceImages(app.db, project, parseInput(ReferenceImagesRequestSchema, request.body));
    app.queue.kick();
    return reply.code(202).send(result);
  });

  app.post('/projects/:id/flow-characters', async (request, reply) => {
    const project = requireProject(request.params);
    const input = parseInput(FlowCharactersRequestSchema, request.body ?? {});
    const result = queueFlowCharacters(app.db, project, input, await characterFiles(input));
    app.queue.kick();
    return reply.code(202).send(result);
  });

  app.get('/projects/:id/flow-characters', (request) => listFlowCharacters(app.db, requireProject(request.params).id));

  app.post('/projects/:id/flow-characters/discard', (request, reply) => {
    const project = requireProject(request.params);
    const job = queueDiscardFlowCharacter(app.db, project, parseInput(DiscardFlowCharacterRequestSchema, request.body));
    app.queue.kick();
    return reply.code(202).send(job);
  });

  app.post('/projects/:id/uploads', async (request, reply) => {
    const project = requireProject(request.params);
    const job = await queueUpload(app.db, project, parseInput(UploadRequestSchema, request.body));
    app.queue.kick();
    return reply.code(202).send(job);
  });

  /**
   * Upload an image sent as the raw request body (the dashboard's file picker):
   * the server keeps it under the project's output folder, then queues the same
   * upload job as `POST /projects/:id/uploads`.
   */
  void app.register((scope, _options, registered) => {
    scope.addContentTypeParser(UPLOAD_FILE_TYPES, { parseAs: 'buffer', bodyLimit: UPLOAD_FILE_MAX_BYTES }, (_request, body, done) => done(null, body));
    const imageBody = (body: unknown): Buffer => {
      if (!Buffer.isBuffer(body) || body.length === 0) {
        throw new HttpError(415, `Send the image as the request body with Content-Type ${UPLOAD_FILE_TYPES.join(', ')}`);
      }
      return body;
    };

    /** Keep an image for a later request (a Flow character's portrait_path / body_path); answers its path. */
    scope.post('/projects/:id/files', { bodyLimit: UPLOAD_FILE_MAX_BYTES }, async (request, reply) => {
      const project = requireProject(request.params);
      const body = imageBody(request.body);
      const { file_name } = parseInput(StoredFileQuerySchema, request.query);
      const path = await storeUploadedImage(project, body, file_name, app.queue.outputRoot);
      return reply.code(201).send({ path, file_name: basename(path) });
    });

    scope.post('/projects/:id/uploads/file', { bodyLimit: UPLOAD_FILE_MAX_BYTES }, async (request, reply) => {
      const project = requireProject(request.params);
      const body = imageBody(request.body);
      const query = parseInput(UploadFileQuerySchema, request.query);
      const fields = {
        entity_id: query.entity_id,
        scene_id: query.scene_id,
        orientation: query.orientation,
      };
      // Check the fields before keeping the file, so a bad request leaves nothing behind.
      parseInput(UploadRequestSchema, { path: '/pending', ...fields });
      const path = await storeUploadedImage(project, body, query.file_name, app.queue.outputRoot);
      try {
        const job = await queueUpload(app.db, project, parseInput(UploadRequestSchema, { path, ...fields }));
        app.queue.kick();
        return await reply.code(202).send(job);
      } catch (error) {
        await rm(path, { force: true });
        throw error;
      }
    });
    registered();
  });

  app.post('/videos/:id/scene-images', (request, reply) => {
    const result = queueSceneImages(app.db, idParam(request.params), parseInput(SceneImagesRequestSchema, request.body));
    app.queue.kick();
    return reply.code(202).send(result);
  });

  app.post('/videos/:id/scene-videos', (request, reply) => {
    const result = queueSceneVideos(app.db, idParam(request.params), parseInput(SceneVideosRequestSchema, request.body));
    app.queue.kick();
    return reply.code(202).send(result);
  });

  app.post('/videos/:id/upscale', (request) => {
    if (!getVideo(app.db, idParam(request.params))) throw notFound('Video');
    throw unsupported('video_upscale');
  });
};
