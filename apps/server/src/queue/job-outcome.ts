import type { Database } from 'better-sqlite3';
import type { MediaStatus, Orientation, QueueJob, SceneUpdate } from '@scenewright/shared';
import { updateEntity } from '../repositories/entity-repository.js';
import {
  refreshReferenceTitleFlags,
  upsertFlowAsset,
  type FlowAsset,
  type FlowAssetFlag,
  type FlowAssetRole,
} from '../repositories/flow-asset-repository.js';
import { updateScene } from '../repositories/scene-repository.js';
import { updateRow } from '../repositories/sql.js';
import type { JobExtra, JobTarget } from './job-extra.js';

export interface ProducedMedia {
  media_id: string;
  title: string | null;
  local_path: string | null;
  width: number | null;
  height: number | null;
}

function roleFor(job: QueueJob, target: JobTarget | null): FlowAssetRole {
  if (job.kind === 'upload') return 'upload';
  if (!target) return 'extra';
  if (target.type === 'entity') return 'reference';
  if (target.type !== 'scene') return 'extra';
  return target.slot === 'video' ? 'scene_video' : 'scene_image';
}

function sceneSlotPatch(
  orientation: Orientation,
  slot: 'image' | 'video',
  values: { url?: string | null; media_id?: string | null; status: MediaStatus },
): SceneUpdate {
  const prefix = orientation === 'VERTICAL' ? 'vertical' : 'horizontal';
  const patch: Record<string, unknown> = { [`${prefix}_${slot}_status`]: values.status };
  if (values.url !== undefined) patch[`${prefix}_${slot}_url`] = values.url;
  if (values.media_id !== undefined) patch[`${prefix}_${slot}_media_id`] = values.media_id;
  return patch;
}

/** Record a Flow asset that no job asked for (Flow Agent extras or failed checks). */
export function recordFlaggedAsset(
  db: Database,
  projectId: string,
  media: ProducedMedia & { kind?: 'image' | 'video' },
  flag: FlowAssetFlag,
  jobId: string | null = null,
): FlowAsset {
  return upsertFlowAsset(db, {
    project_id: projectId,
    media_id: media.media_id,
    title: media.title,
    kind: media.kind ?? 'image',
    role: 'extra',
    job_id: jobId,
    local_path: media.local_path,
    width: media.width,
    height: media.height,
    flag,
  });
}

/**
 * Store what a successful job produced: the Flow asset mapping, the entity's
 * reference image or the scene slot, and the originating request.
 */
export function applyJobSuccess(db: Database, job: QueueJob, extra: JobExtra, media: ProducedMedia): void {
  const isVideo = ['i2v', 'r2v', 't2v'].includes(job.kind);
  db.transaction(() => {
    const target = extra.target;
    if (job.project_id) {
      upsertFlowAsset(db, {
        project_id: job.project_id,
        media_id: media.media_id,
        title: media.title,
        kind: isVideo ? 'video' : 'image',
        role: roleFor(job, target),
        character_id: target?.type === 'entity' ? target.entity_id : null,
        scene_id: target?.type === 'scene' ? target.scene_id : null,
        orientation: job.orientation,
        job_id: job.id,
        local_path: media.local_path,
        width: media.width,
        height: media.height,
      });
    }
    if (target?.type === 'entity') {
      updateEntity(db, target.entity_id, { media_id: media.media_id, reference_image_url: media.local_path });
      if (job.project_id) refreshReferenceTitleFlags(db, job.project_id);
    } else if (target?.type === 'scene' && job.orientation) {
      updateScene(
        db,
        target.scene_id,
        sceneSlotPatch(job.orientation, target.slot, { url: media.local_path, media_id: media.media_id, status: 'COMPLETED' }),
      );
    }
    if (job.request_id) {
      updateRow(db, 'request', job.request_id, {
        status: 'COMPLETED',
        media_id: media.media_id,
        output_url: media.local_path,
        error_message: null,
      });
    }
  })();
}

/** Mark the job's target and request FAILED (unless the job was re-queued). */
export function applyJobFailure(db: Database, job: QueueJob, extra: JobExtra | null, message: string): void {
  db.transaction(() => {
    const target = extra?.target;
    if (target?.type === 'scene' && job.orientation) {
      updateScene(db, target.scene_id, sceneSlotPatch(job.orientation, target.slot, { status: 'FAILED' }));
    }
    if (job.request_id) updateRow(db, 'request', job.request_id, { status: 'FAILED', error_message: message });
  })();
}
