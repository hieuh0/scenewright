import type { Database } from 'better-sqlite3';
import type { ChainType, Scene, SceneCreateSchema, SceneUpdate } from '@scenewright/shared';
import type { z } from 'zod';
import { nowIso } from '../db/database.js';
import { HttpError, notFound } from '../http/errors.js';
import { applyScenePrefix } from '../prompts/scene-prompt.js';
import { findMaterial } from '../repositories/material-repository.js';
import { getProject } from '../repositories/project-repository.js';
import {
  deleteScene,
  getScene,
  insertScene,
  nextSceneOrder,
  shiftScenesFrom,
  updateScene,
} from '../repositories/scene-repository.js';
import { getVideo } from '../repositories/video-repository.js';

/**
 * Enforce chain rules: ROOT has no parent, CONTINUATION needs one, and a
 * parent must be another scene of the same video without forming a cycle.
 */
function assertValidChain(
  db: Database,
  videoId: string,
  chainType: ChainType,
  parentId: string | null | undefined,
  sceneId?: string,
): void {
  if (chainType === 'ROOT' && parentId) {
    throw new HttpError(400, 'A ROOT scene cannot have parent_scene_id');
  }
  if (chainType === 'CONTINUATION' && !parentId) {
    throw new HttpError(400, 'A CONTINUATION scene requires parent_scene_id');
  }
  if (!parentId) return;

  const parent = getScene(db, parentId);
  if (!parent || parent.video_id !== videoId) {
    throw new HttpError(400, 'parent_scene_id must reference a scene in the same video');
  }
  if (sceneId === undefined) return;
  for (let current: Scene | undefined = parent; current; ) {
    if (current.id === sceneId) {
      throw new HttpError(400, 'parent_scene_id would create a cycle in the scene chain');
    }
    current = current.parent_scene_id ? getScene(db, current.parent_scene_id) : undefined;
  }
}

/**
 * Create a scene. The project material's scene prefix is prepended to the
 * prompt. Without `display_order` the scene goes to the end of the video; an
 * INSERT scene with an explicit order pushes later scenes down by one.
 */
export function createScene(db: Database, videoId: string, input: z.output<typeof SceneCreateSchema>): Scene {
  const video = getVideo(db, videoId);
  if (!video) throw notFound('Video');
  assertValidChain(db, videoId, input.chain_type, input.parent_scene_id);

  const project = getProject(db, video.project_id);
  const material = project ? findMaterial(db, project.material) : undefined;
  const prompt = applyScenePrefix(input.prompt, material?.scene_prefix);

  return db.transaction(() => {
    let displayOrder = input.display_order ?? nextSceneOrder(db, videoId);
    if (input.chain_type === 'INSERT' && input.display_order !== undefined) {
      shiftScenesFrom(db, videoId, input.display_order);
      displayOrder = input.display_order;
    }
    return insertScene(db, { ...input, video_id: videoId, display_order: displayOrder, prompt });
  })();
}

export function editScene(db: Database, scene: Scene, patch: SceneUpdate): Scene | undefined {
  if (patch.chain_type !== undefined || patch.parent_scene_id !== undefined) {
    const chainType = patch.chain_type ?? scene.chain_type;
    const parentId = patch.parent_scene_id !== undefined ? patch.parent_scene_id : scene.parent_scene_id;
    assertValidChain(db, scene.video_id, chainType, parentId, scene.id);
  }
  return updateScene(db, scene.id, patch);
}

/**
 * Delete a scene. Its CONTINUATION children lose their source image, so they
 * become ROOT scenes of their own chains.
 */
export function removeScene(db: Database, sceneId: string): boolean {
  return db.transaction(() => {
    db.prepare(
      `UPDATE scene SET chain_type = 'ROOT', parent_scene_id = NULL, updated_at = ?
       WHERE parent_scene_id = ? AND chain_type = 'CONTINUATION'`,
    ).run(nowIso(), sceneId);
    return deleteScene(db, sceneId);
  })();
}
