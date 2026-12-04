import type { Database } from 'better-sqlite3';
import { z } from 'zod';
import {
  IdSchema,
  OrientationSchema,
  VideoModeSchema,
  VideoResolutionSchema,
  type FlowAssetRef,
  type QueueJob,
  type RequestType,
  type Scene,
  type VideoMode,
} from '@scenewright/shared';
import { HttpError, notFound } from '../http/errors.js';
import { assetSharingTitle, sceneAssetFor } from '../repositories/flow-asset-repository.js';
import { listScenes } from '../repositories/scene-repository.js';
import { getVideo } from '../repositories/video-repository.js';
import { VIDEO_MODELS } from '../services/model-catalog.js';
import { markSceneSlotProcessing } from './image-pipeline.js';
import {
  createRequestAndJob,
  hasOpenRequest,
  resolveModelLabel,
  resolveReferences,
  type QueuedResult,
  type Skipped,
} from './job-factory.js';

export const SceneVideosRequestSchema = z.strictObject({
  orientation: OrientationSchema,
  mode: VideoModeSchema.default('first_frame'),
  duration_s: z.number().int().min(1).max(30),
  resolution: VideoResolutionSchema.default('720p'),
  model_label: z.string().min(1).optional(),
  scene_ids: z.array(IdSchema).max(500).optional(),
  force: z.boolean().default(false),
  /**
   * Chain scenes: each video runs from its scene's image to the next scene's
   * image (Flow's first + last frame), prompted with `transition_prompt`.
   */
  chain: z.boolean().default(false),
});

/** Omni accepts at most 7 reference images (Flow Kit's OMNI_FLASH_MAX_REFERENCE_IMAGES). */
const MAX_VIDEO_REFERENCES = 7;
const VIDEO_REQUEST_TYPES = ['GENERATE_VIDEO', 'REGENERATE_VIDEO', 'GENERATE_VIDEO_REFS'] as const;

/** Features Flow Kit had (or planned) that the Flow UI does not offer. */
export const UNSUPPORTED_VIDEO_FEATURES = {
  video_upscale: 'Flow has no video upscale control in its UI; upscaling is not supported.',
  veo_reference: 'Veo has no reference-image (r2v) mode in the Flow UI; use Omni for reference videos.',
} as const;

export function unsupported(feature: keyof typeof UNSUPPORTED_VIDEO_FEATURES): HttpError {
  return new HttpError(422, `Unsupported: ${UNSUPPORTED_VIDEO_FEATURES[feature]}`, { code: 'UNSUPPORTED', feature });
}

/** Durations each model offers in the Flow UI (Omni values from Flow Kit's omni_flash.py). */
function allowedDurations(modelLabel: string): readonly number[] {
  if (modelLabel.startsWith('Omni 1.2')) return Array.from({ length: 13 }, (_, i) => i + 3);
  if (modelLabel.startsWith('Omni')) return [4, 6, 8, 10];
  return [4, 6, 8];
}

function kindFor(mode: VideoMode): 'i2v' | 'r2v' | 't2v' {
  if (mode === 'reference') return 'r2v';
  if (mode === 'text') return 't2v';
  return 'i2v';
}

function imageRef(db: Database, scene: Scene, orientation: 'VERTICAL' | 'HORIZONTAL'): FlowAssetRef | null {
  const asset = sceneAssetFor(db, scene.id, 'scene_image', orientation);
  return asset?.title ? { name: `scene ${scene.display_order}`, title: asset.title, media_id: asset.media_id } : null;
}

/**
 * Queue scene videos: image-to-video from each scene's image (Veo or Omni),
 * Omni first+last frame, reference or text modes, and chaining with
 * `transition_prompt`. Video jobs always use the `click` driver: generating
 * video through Flow Agent has not been verified.
 */
export function queueSceneVideos(
  db: Database,
  videoId: string,
  input: z.output<typeof SceneVideosRequestSchema>,
): QueuedResult {
  const video = getVideo(db, videoId);
  if (!video) throw notFound('Video');
  const modelLabel = resolveModelLabel(db, 'video', input.model_label);
  const family = VIDEO_MODELS.find((model) => model.ui_label === modelLabel)?.family;
  const mode: VideoMode = input.chain ? 'first_last' : input.mode;
  if (family === 'veo' && mode === 'reference') throw unsupported('veo_reference');
  if (!allowedDurations(modelLabel).includes(input.duration_s)) {
    throw new HttpError(400, `${modelLabel} offers ${allowedDurations(modelLabel).join(', ')} second videos, not ${input.duration_s}`);
  }
  const { orientation } = input;
  const all = listScenes(db, videoId);
  const wanted = input.scene_ids ? new Set(input.scene_ids) : null;
  const scenes = all.filter((scene) => !wanted || wanted.has(scene.id));
  if (wanted && scenes.length !== wanted.size) throw new HttpError(400, 'Some scene_ids are not in this video');
  const queued: QueueJob[] = [];
  const skipped: Skipped[] = [];

  for (const scene of scenes) {
    const status = scene[orientation === 'VERTICAL' ? 'vertical_video_status' : 'horizontal_video_status'];
    if (status === 'PROCESSING' || hasOpenRequest(db, { scene_id: scene.id, orientation, types: VIDEO_REQUEST_TYPES })) {
      skipped.push({ id: scene.id, reason: 'a video is already queued' });
      continue;
    }
    if (status === 'COMPLETED' && !input.force) {
      skipped.push({ id: scene.id, reason: 'scene already has a video (use force to regenerate)' });
      continue;
    }
    let sceneMode = mode;
    const next = all[all.indexOf(scene) + 1];
    let start: FlowAssetRef | null = null;
    let end: FlowAssetRef | null = null;
    let ingredients: FlowAssetRef[] = [];
    if (sceneMode === 'first_frame' || sceneMode === 'first_last') {
      start = imageRef(db, scene, orientation);
      if (!start) {
        skipped.push({ id: scene.id, reason: 'scene image is not in Flow yet' });
        continue;
      }
    }
    if (sceneMode === 'first_last') {
      end = next ? imageRef(db, next, orientation) : null;
      if (!end && input.chain && !next) {
        sceneMode = 'first_frame'; // the last scene of a chain has nothing to run into
      } else if (!end) {
        skipped.push({ id: scene.id, reason: 'next scene image is not in Flow yet' });
        continue;
      }
    }
    if (sceneMode === 'reference') {
      const refs = resolveReferences(db, video.project_id, scene.character_names ?? [], { characters: true });
      if (!refs.ok) {
        skipped.push({ id: scene.id, reason: refs.reason });
        continue;
      }
      const sceneImage = imageRef(db, scene, orientation);
      ingredients = [...refs.refs, ...(sceneImage ? [sceneImage] : [])].slice(0, MAX_VIDEO_REFERENCES);
      if (ingredients.length === 0) {
        skipped.push({ id: scene.id, reason: 'reference mode needs at least one reference image' });
        continue;
      }
    }
    // A frame or ingredient is attached by its Flow title: a shared title could attach another image.
    const ambiguous = [start, end, ...ingredients].find(
      (ref): ref is FlowAssetRef =>
        ref !== null && !ref.character && assetSharingTitle(db, video.project_id, ref.title, ref.media_id ?? '') !== undefined,
    );
    if (ambiguous) {
      const other = assetSharingTitle(db, video.project_id, ambiguous.title, ambiguous.media_id ?? '');
      skipped.push({
        id: scene.id,
        reason: `the Flow title "${ambiguous.title}" (${ambiguous.name}) is shared with another image in the project; rename one in Flow, then PATCH /flow-assets/${other?.id ?? '<id>'} with its new title`,
      });
      continue;
    }
    const basePrompt = scene.video_prompt ?? scene.prompt ?? '';
    const prompt = (sceneMode === 'first_last' ? scene.transition_prompt ?? basePrompt : basePrompt).trim();
    if (!prompt) {
      skipped.push({ id: scene.id, reason: 'scene has no video prompt' });
      continue;
    }
    const type: RequestType = sceneMode === 'reference' ? 'GENERATE_VIDEO_REFS' : status === 'COMPLETED' ? 'REGENERATE_VIDEO' : 'GENERATE_VIDEO';
    queued.push(
      createRequestAndJob(db, {
        request: { type, project_id: video.project_id, video_id: videoId, scene_id: scene.id, source_media_id: start?.media_id ?? null },
        kind: kindFor(sceneMode),
        driver: 'click',
        prompt,
        orientation,
        project_id: video.project_id,
        extra: {
          target: { type: 'scene', scene_id: scene.id, slot: 'video' },
          model_label: modelLabel,
          ingredients,
          video: { mode: sceneMode, duration_s: input.duration_s, resolution: input.resolution, start, end },
        },
      }),
    );
    markSceneSlotProcessing(db, scene, orientation, 'video');
  }
  return { queued, skipped };
}
