import type { Entity, MediaStatus, Orientation, Scene, Video } from '@scenewright/shared';

export type SceneStage = 'image' | 'video' | 'upscale';
export const SCENE_STAGES: readonly SceneStage[] = ['image', 'video', 'upscale'];

export interface StageCount {
  done: number;
  processing: number;
  failed: number;
  pending: number;
  total: number;
}

export function count(statuses: readonly MediaStatus[]): StageCount {
  return {
    done: statuses.filter((s) => s === 'COMPLETED').length,
    processing: statuses.filter((s) => s === 'PROCESSING').length,
    failed: statuses.filter((s) => s === 'FAILED').length,
    pending: statuses.filter((s) => s === 'PENDING').length,
    total: statuses.length,
  };
}

/**
 * The orientation a video is produced in: its own setting, else whichever
 * orientation scenes filled first, else vertical. Same rule as the server's
 * post-production workspace.
 */
export function videoOrientation(video: Pick<Video, 'orientation'> | null, scenes: readonly Scene[]): Orientation {
  if (video?.orientation) return video.orientation;
  for (const scene of scenes) {
    if (scene.horizontal_video_url || scene.horizontal_image_url) return 'HORIZONTAL';
    if (scene.vertical_video_url || scene.vertical_image_url) return 'VERTICAL';
  }
  return 'VERTICAL';
}

export function sceneStageStatus(scene: Scene, stage: SceneStage, orientation: Orientation): MediaStatus {
  return orientation === 'VERTICAL' ? scene[`vertical_${stage}_status`] : scene[`horizontal_${stage}_status`];
}

/** An entity's reference is ready once it has a Flow media id or a reference image. */
export function entityStatus(entity: Entity): MediaStatus {
  return entity.media_id || entity.reference_image_url ? 'COMPLETED' : 'PENDING';
}

export function videoStageBreakdown(scenes: readonly Scene[], orientation: Orientation): Record<SceneStage, StageCount> {
  return {
    image: count(scenes.map((s) => sceneStageStatus(s, 'image', orientation))),
    video: count(scenes.map((s) => sceneStageStatus(s, 'video', orientation))),
    upscale: count(scenes.map((s) => sceneStageStatus(s, 'upscale', orientation))),
  };
}

export type VideoState = 'COMPLETED' | 'RUNNING' | 'QUEUED';

export function videoState(scenes: readonly Scene[], orientation: Orientation): VideoState {
  const breakdown = videoStageBreakdown(scenes, orientation);
  if (scenes.length > 0 && SCENE_STAGES.every((stage) => breakdown[stage].done === scenes.length)) return 'COMPLETED';
  return SCENE_STAGES.some((stage) => breakdown[stage].processing > 0) ? 'RUNNING' : 'QUEUED';
}

export function percent(done: number, total: number): number {
  return total > 0 ? Math.round((done / total) * 100) : 0;
}
