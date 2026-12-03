import { SceneCleanupQuerySchema, SceneCreateSchema, SceneUpdateSchema } from '@scenewright/shared';
import { notFound, parseInput } from '../http/errors.js';
import { idParam } from '../http/params.js';
import { deleteScenesBySource, getScene, listScenes } from '../repositories/scene-repository.js';
import { getVideo } from '../repositories/video-repository.js';
import { createScene, editScene, removeScene } from '../services/scenes.js';
import type { RouteModule } from './route-module.js';

export const sceneRoutes: RouteModule = (app) => {
  app.get('/videos/:id/scenes', (request) => {
    const videoId = idParam(request.params);
    if (!getVideo(app.db, videoId)) throw notFound('Video');
    return listScenes(app.db, videoId);
  });

  app.post('/videos/:id/scenes', (request, reply) => {
    const videoId = idParam(request.params);
    const scene = createScene(app.db, videoId, parseInput(SceneCreateSchema, request.body));
    return reply.code(201).send(scene);
  });

  /** Remove all scenes of one source (default `system`) and renumber the rest. */
  app.delete('/videos/:id/scenes', (request) => {
    const videoId = idParam(request.params);
    if (!getVideo(app.db, videoId)) throw notFound('Video');
    const { source } = parseInput(SceneCleanupQuerySchema, request.query);
    return deleteScenesBySource(app.db, videoId, source);
  });

  app.get('/scenes/:id', (request) => {
    const scene = getScene(app.db, idParam(request.params));
    if (!scene) throw notFound('Scene');
    return scene;
  });

  app.patch('/scenes/:id', (request) => {
    const scene = getScene(app.db, idParam(request.params));
    if (!scene) throw notFound('Scene');
    const updated = editScene(app.db, scene, parseInput(SceneUpdateSchema, request.body));
    if (!updated) throw notFound('Scene');
    return updated;
  });

  app.delete('/scenes/:id', (request) => {
    if (!removeScene(app.db, idParam(request.params))) throw notFound('Scene');
    return { ok: true };
  });
};
