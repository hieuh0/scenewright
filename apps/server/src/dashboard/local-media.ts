import { z } from 'zod';
import { IdSchema } from '@scenewright/shared';
import type { Orientation } from '@scenewright/shared';
import { notFound, parseInput } from '../http/errors.js';
import { idParam } from '../http/params.js';
import { loadVideoWorkspace, localMediaPath, sceneClipPath } from '../post-production/workspace.js';
import { getEntity } from '../repositories/entity-repository.js';
import { getScene } from '../repositories/scene-repository.js';
import { getVideo } from '../repositories/video-repository.js';
import type { RouteModule } from '../routes/route-module.js';
import { MEDIA_TYPES, sendFile } from './file-response.js';

const OrientationParam = z.enum(['vertical', 'horizontal']);
const SceneMediaParams = z.object({ id: IdSchema, orientation: OrientationParam, slot: z.enum(['image', 'video', 'upscale', 'clip']) });
const VideoMediaParams = z.object({ id: IdSchema, orientation: OrientationParam });

function toOrientation(value: 'vertical' | 'horizontal'): Orientation {
  return value === 'vertical' ? 'VERTICAL' : 'HORIZONTAL';
}

/** A stored media reference that is a local file (not a remote URL), or a 404. */
function localFile(reference: string | null | undefined): string {
  const path = localMediaPath(reference);
  if (!path) throw notFound('Local media');
  return path;
}

/**
 * Stream the local files the database points at, so the dashboard can show
 * images and play clips that live on disk. Only paths stored on a scene,
 * entity or video (or the canonical clip files next to them) are served, and
 * only media extensions.
 */
export const localMediaRoutes: RouteModule = (app) => {
  app.get('/local-media/scenes/:id/:orientation/:slot', async (request, reply) => {
    const { id, orientation, slot } = parseInput(SceneMediaParams, request.params);
    const scene = getScene(app.db, id);
    if (!scene) throw notFound('Scene');
    if (slot === 'clip') {
      const clip = sceneClipPath(loadVideoWorkspace(app.db, scene.video_id, toOrientation(orientation)), scene);
      if (!clip) throw notFound('Clip');
      return sendFile(request, reply, clip, MEDIA_TYPES);
    }
    return sendFile(request, reply, localFile(scene[`${orientation}_${slot}_url`]), MEDIA_TYPES);
  });

  app.get('/local-media/entities/:id', async (request, reply) => {
    const entity = getEntity(app.db, idParam(request.params));
    if (!entity) throw notFound('Entity');
    return sendFile(request, reply, localFile(entity.reference_image_url), MEDIA_TYPES);
  });

  app.get('/local-media/videos/:id/:orientation', async (request, reply) => {
    const { id, orientation } = parseInput(VideoMediaParams, request.params);
    const video = getVideo(app.db, id);
    if (!video) throw notFound('Video');
    return sendFile(request, reply, localFile(orientation === 'vertical' ? video.vertical_url : video.horizontal_url), MEDIA_TYPES);
  });
};
