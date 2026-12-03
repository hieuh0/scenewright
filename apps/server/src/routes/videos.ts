import { VideoCreateSchema, VideoUpdateSchema } from '@scenewright/shared';
import { notFound, parseInput } from '../http/errors.js';
import { idParam } from '../http/params.js';
import { getProject } from '../repositories/project-repository.js';
import {
  deleteVideo,
  getVideo,
  insertVideo,
  listVideos,
  nextVideoOrder,
  updateVideo,
} from '../repositories/video-repository.js';
import type { RouteModule } from './route-module.js';

export const videoRoutes: RouteModule = (app) => {
  app.get('/projects/:id/videos', (request) => {
    const projectId = idParam(request.params);
    if (!getProject(app.db, projectId)) throw notFound('Project');
    return listVideos(app.db, projectId);
  });

  app.post('/projects/:id/videos', (request, reply) => {
    const projectId = idParam(request.params);
    if (!getProject(app.db, projectId)) throw notFound('Project');
    const input = parseInput(VideoCreateSchema, request.body);
    const video = insertVideo(app.db, {
      ...input,
      project_id: projectId,
      display_order: input.display_order ?? nextVideoOrder(app.db, projectId),
    });
    return reply.code(201).send(video);
  });

  app.get('/videos/:id', (request) => {
    const video = getVideo(app.db, idParam(request.params));
    if (!video) throw notFound('Video');
    return video;
  });

  app.patch('/videos/:id', (request) => {
    const id = idParam(request.params);
    const video = updateVideo(app.db, id, parseInput(VideoUpdateSchema, request.body));
    if (!video) throw notFound('Video');
    return video;
  });

  app.delete('/videos/:id', (request) => {
    if (!deleteVideo(app.db, idParam(request.params))) throw notFound('Video');
    return { ok: true };
  });
};
