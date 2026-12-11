import type { Database } from 'better-sqlite3';
import { z } from 'zod';
import {
  IdSchema,
  mentionedNames,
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
import { listFlowCharacters } from '../repositories/flow-character-repository.js';
import { listScenes } from '../repositories/scene-repository.js';
import { getVideo } from '../repositories/video-repository.js';
import { markSceneSlotProcessing } from './image-pipeline.js';
import {
  createRequestAndJob,
  hasOpenRequest,
  resolveModelLabel,
  resolveReferences,
  withMentionedCharacters,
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
} as const;

export function unsupported(feature: keyof typeof UNSUPPORTED_VIDEO_FEATURES): HttpError {
  return new HttpError(422, `Unsupported: ${UNSUPPORTED_VIDEO_FEATURES[feature]}`, { code: 'UNSUPPORTED', feature });
}

/**
 * Durations each model offers in the Flow UI (seen 04/12): Omni 1.2 Flash has a
 * 3-15 s length slider; Veo 3.1 - Lite has no length control and makes 8 s.
 */
function allowedDurations(modelLabel: string): readonly number[] {
  if (modelLabel.startsWith('Omni')) return Array.from({ length: 13 }, (_, i) => i + 3);
  return [8];
}

/** A spoken line: a speech verb or a quoted line ("..." or “...”). */
const SPOKEN_LINE = /\b(say|says|said|ask|asks|asked|shout|shouts|shouted|whisper|whispers|whispered|reply|replies|replied|answer|answers|answered|tell|tells|told|speak|speaks|sing|sings)\b|"[^"]+"|“[^”]+”/i;

/**
 * Why a Veo video of this prompt will lose a character's voice, or null: Veo takes
 * mentions but speaks lines in its own voice (seen 09/12); only Omni keeps `flow_voice`.
 */
export function veoDialogueWarning(modelLabel: string, prompt: string, voiced: readonly string[]): string | null {
  if (!modelLabel.startsWith('Veo')) return null;
  const speakers = mentionedNames(prompt, voiced);
  if (speakers.length === 0 || !SPOKEN_LINE.test(prompt)) return null;
  return `${modelLabel} does not speak in the characters' voices; ${speakers.map((name) => `@${name}`).join(', ')} will lose their voice. Use "Omni 1.2 Flash" for on-screen dialogue`;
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
  const mode: VideoMode = input.chain ? 'first_last' : input.mode;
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
  const warnings: Skipped[] = [];
  const voiced = listFlowCharacters(db, video.project_id)
    .filter((fc) => fc.voice)
    .map((fc) => fc.name);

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
    // The extension picks a frame or ingredient that has a media id by its picture, so a title shared
    // with another image does not matter (a redone image keeps its prompt's title), and it selects each
    // frame's version of an edit stack before attaching it, so a scene can run into its CONTINUATION
    // (seen 11/12). Only a ref without a media id is still picked by title alone.
    const ambiguous = [start, end, ...ingredients].find(
      (ref): ref is FlowAssetRef =>
        ref !== null && !ref.character && !ref.media_id && assetSharingTitle(db, video.project_id, ref.title, '') !== undefined,
    );
    if (ambiguous) {
      const other = assetSharingTitle(db, video.project_id, ambiguous.title, '');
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
    // Characters the prompt mentions as @<name> go in as Flow mentions in every mode (Frames has
    // no ingredient button, but takes mentions). Omni takes at most 7 references in all.
    ingredients = withMentionedCharacters(db, video.project_id, prompt, ingredients).slice(0, MAX_VIDEO_REFERENCES);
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
    const warning = veoDialogueWarning(modelLabel, prompt, voiced);
    if (warning) warnings.push({ id: scene.id, reason: warning });
  }
  return { queued, skipped, warnings };
}
