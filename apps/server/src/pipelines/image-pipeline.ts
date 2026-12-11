import { isAbsolute } from 'node:path';
import type { Database } from 'better-sqlite3';
import { z } from 'zod';
import {
  DriverSchema,
  type FlowAssetRef,
  IdSchema,
  mentionedNames,
  OrientationSchema,
  type Orientation,
  type Project,
  type Scene,
  type QueueJob,
} from '@scenewright/shared';
import { HttpError, notFound } from '../http/errors.js';
import { readImageInfo } from '../media/image-size.js';
import { localImageFile } from './local-image.js';
import { getEntity, listProjectEntities } from '../repositories/entity-repository.js';
import { listFlowAssets, sceneAssetFor } from '../repositories/flow-asset-repository.js';
import { getFlowCharacter, listFlowCharacters } from '../repositories/flow-character-repository.js';
import { openCharacterJob } from './character-pipeline.js';
import { getScene, listScenes, updateScene } from '../repositories/scene-repository.js';
import { getVideo } from '../repositories/video-repository.js';
import {
  createRequestAndJob,
  findEntityByName,
  hasOpenRequest,
  resolveModelLabel,
  resolveReferences,
  withMentionedCharacters,
  type QueuedResult,
  type Skipped,
} from './job-factory.js';

export const ReferenceImagesRequestSchema = z.strictObject({
  driver: DriverSchema.default('agent'),
  entity_ids: z.array(IdSchema).max(200).optional(),
  /** Generate again even when the entity already has a reference image. */
  force: z.boolean().default(false),
  model_label: z.string().min(1).optional(),
});

export const SceneImagesRequestSchema = z.strictObject({
  orientation: OrientationSchema,
  /**
   * Left out, each scene picks its own: `click` when it shows a Flow character
   * (in `character_names` or as an `@<name>` mention), otherwise `agent`.
   */
  driver: DriverSchema.optional(),
  scene_ids: z.array(IdSchema).max(500).optional(),
  force: z.boolean().default(false),
  model_label: z.string().min(1).optional(),
});

export const UploadRequestSchema = z
  .strictObject({
    path: z.string().min(1).refine(isAbsolute, 'path must be absolute'),
    entity_id: IdSchema.optional(),
    scene_id: IdSchema.optional(),
    orientation: OrientationSchema.optional(),
  })
  .refine((value) => !(value.entity_id && value.scene_id), { message: 'Give entity_id or scene_id, not both' });

const ENTITY_REQUEST_TYPES = ['GENERATE_CHARACTER_IMAGE', 'REGENERATE_CHARACTER_IMAGE', 'EDIT_CHARACTER_IMAGE'] as const;
const SCENE_IMAGE_REQUEST_TYPES = ['GENERATE_IMAGE', 'REGENERATE_IMAGE', 'EDIT_IMAGE'] as const;

/** Flow Kit's rule: locations get a landscape reference, everything else a portrait. */
export function referenceOrientation(entityType: string): Orientation {
  return entityType === 'location' ? 'HORIZONTAL' : 'VERTICAL';
}

/** Queue one reference image per entity of the project (characters, props, locations, ...). */
export function queueReferenceImages(
  db: Database,
  project: Project,
  input: z.output<typeof ReferenceImagesRequestSchema>,
): QueuedResult {
  const modelLabel = resolveModelLabel(db, 'image', input.model_label);
  const wanted = input.entity_ids ? new Set(input.entity_ids) : null;
  const entities = listProjectEntities(db, project.id).filter((entity) => !wanted || wanted.has(entity.id));
  if (wanted && entities.length !== wanted.size) throw new HttpError(400, 'Some entity_ids are not linked to this project');
  const queued: QueueJob[] = [];
  const skipped: Skipped[] = [];
  for (const entity of entities) {
    const prompt = entity.image_prompt?.trim();
    if (!prompt) {
      skipped.push({ id: entity.id, reason: 'entity has no image_prompt' });
      continue;
    }
    if (!wanted && (getFlowCharacter(db, project.id, entity.id) || openCharacterJob(db, project.id, entity.id))) {
      // Scenes attach its Flow character instead; name it in entity_ids to make one anyway.
      skipped.push({ id: entity.id, reason: 'entity has a Flow character; it needs no reference image' });
      continue;
    }
    if (hasOpenRequest(db, { character_id: entity.id, types: ENTITY_REQUEST_TYPES })) {
      skipped.push({ id: entity.id, reason: 'a reference image is already queued' });
      continue;
    }
    if (entity.media_id && !input.force) {
      skipped.push({ id: entity.id, reason: 'entity already has a reference image (use force to regenerate)' });
      continue;
    }
    const orientation = referenceOrientation(entity.entity_type);
    queued.push(
      createRequestAndJob(db, {
        request: {
          type: entity.media_id ? 'REGENERATE_CHARACTER_IMAGE' : 'GENERATE_CHARACTER_IMAGE',
          project_id: project.id,
          character_id: entity.id,
        },
        kind: 'image',
        driver: input.driver,
        prompt,
        orientation,
        project_id: project.id,
        extra: { target: { type: 'entity', entity_id: entity.id }, model_label: modelLabel },
      }),
    );
  }
  return { queued, skipped };
}

function slotStatus(scene: Scene, orientation: Orientation, slot: 'image' | 'video'): string {
  const key = `${orientation === 'VERTICAL' ? 'vertical' : 'horizontal'}_${slot}_status` as const;
  return scene[key];
}

export function markSceneSlotProcessing(db: Database, scene: Scene, orientation: Orientation, slot: 'image' | 'video'): void {
  const prefix = orientation === 'VERTICAL' ? 'vertical' : 'horizontal';
  updateScene(db, scene.id, { [`${prefix}_${slot}_status`]: 'PROCESSING' });
}

/**
 * Queue scene images for a video. ROOT and INSERT scenes are generated with
 * the reference images of their `character_names` attached; CONTINUATION
 * scenes edit their parent's image, which needs the parent done first and
 * always uses the `click` driver (editing through Flow Agent is unverified).
 */
export function queueSceneImages(
  db: Database,
  videoId: string,
  input: z.output<typeof SceneImagesRequestSchema>,
): QueuedResult {
  const video = getVideo(db, videoId);
  if (!video) throw notFound('Video');
  const modelLabel = resolveModelLabel(db, 'image', input.model_label);
  const { orientation } = input;
  const wanted = input.scene_ids ? new Set(input.scene_ids) : null;
  const scenes = listScenes(db, videoId).filter((scene) => !wanted || wanted.has(scene.id));
  if (wanted && scenes.length !== wanted.size) throw new HttpError(400, 'Some scene_ids are not in this video');
  const entities = listProjectEntities(db, video.project_id);
  const characterNames = listFlowCharacters(db, video.project_id).map((fc) => fc.name);
  /** True when the scene shows a Flow character, which only the click driver can attach. */
  const showsFlowCharacter = (scene: Scene, prompt: string): boolean =>
    mentionedNames(prompt, characterNames).length > 0 ||
    (scene.character_names ?? []).some((name) => {
      const entity = findEntityByName(entities, name);
      return entity !== undefined && getFlowCharacter(db, video.project_id, entity.id) !== undefined;
    });
  /** Each project image's shape, by media id: from the orientation it was made in, else its size. */
  const shapes = new Map(
    listFlowAssets(db, video.project_id).map((asset) => [
      asset.media_id,
      asset.orientation ?? (asset.width && asset.height ? (asset.width > asset.height ? 'HORIZONTAL' : 'VERTICAL') : null),
    ]),
  );
  /**
   * Flow Agent draws a scene in the shape of its reference rather than the aspect its message asks
   * for (live 11/12: 9:16 asked with a 16:9 location reference came back 1600x900, twice), so such a
   * scene goes to the click driver, which sets the aspect in Flow's settings.
   */
  const shapeDiffers = (refs: readonly FlowAssetRef[]): boolean =>
    refs.some((ref) => {
      const shape = ref.media_id ? shapes.get(ref.media_id) : null;
      return shape != null && shape !== orientation;
    });
  const queued: QueueJob[] = [];
  const skipped: Skipped[] = [];

  for (const scene of scenes) {
    const status = slotStatus(scene, orientation, 'image');
    if (status === 'PROCESSING' || hasOpenRequest(db, { scene_id: scene.id, orientation, types: SCENE_IMAGE_REQUEST_TYPES })) {
      skipped.push({ id: scene.id, reason: 'an image is already queued' });
      continue;
    }
    if (status === 'COMPLETED' && !input.force) {
      skipped.push({ id: scene.id, reason: 'scene already has an image (use force to regenerate)' });
      continue;
    }
    const prompt = (scene.image_prompt ?? scene.prompt ?? '').trim();
    if (!prompt) {
      skipped.push({ id: scene.id, reason: 'scene has no prompt' });
      continue;
    }

    if (scene.chain_type === 'CONTINUATION' && scene.parent_scene_id) {
      const parent = getScene(db, scene.parent_scene_id);
      const parentAsset = parent ? sceneAssetFor(db, parent.id, 'scene_image', orientation) : undefined;
      if (!parentAsset?.title) {
        skipped.push({ id: scene.id, reason: 'parent scene image is not in Flow yet; generate the parent first' });
        continue;
      }
      queued.push(
        createRequestAndJob(db, {
          request: {
            type: 'EDIT_IMAGE',
            project_id: video.project_id,
            video_id: videoId,
            scene_id: scene.id,
            edit_prompt: prompt,
            source_media_id: parentAsset.media_id,
          },
          kind: 'edit_image',
          driver: 'click',
          prompt,
          orientation,
          project_id: video.project_id,
          extra: {
            target: { type: 'scene', scene_id: scene.id, slot: 'image' },
            model_label: modelLabel,
            source: { name: `scene ${parent?.display_order ?? ''}`.trim(), title: parentAsset.title, media_id: parentAsset.media_id },
            // No mentions in an edit: on 04/12 "@Bim now wears a red scarf" redrew Bim alone instead
            // of editing the scene. The driver types such names as plain words.
          },
        }),
      );
      markSceneSlotProcessing(db, scene, orientation, 'image');
      continue;
    }

    // Flow Agent attaches references by image title; only the click driver can attach a Flow
    // character, so a scene that shows one goes to the click driver unless the caller chose a driver.
    let driver = input.driver ?? (showsFlowCharacter(scene, prompt) ? 'click' : 'agent');
    let refs = resolveReferences(db, video.project_id, scene.character_names ?? [], { characters: driver === 'click' });
    // Flow Agent only speeds things up: a scene it cannot draw right (a reference of another shape) or
    // cannot attach at all (a reference whose title is shared, a Flow character with no reference)
    // goes to the click driver, which sets the aspect and picks references by their picture.
    if (!input.driver && driver === 'agent' && (!refs.ok || shapeDiffers(refs.refs))) {
      const click = resolveReferences(db, video.project_id, scene.character_names ?? [], { characters: true });
      if (click.ok) {
        driver = 'click';
        refs = click;
      }
    }
    if (!refs.ok) {
      skipped.push({ id: scene.id, reason: refs.reason });
      continue;
    }
    queued.push(
      createRequestAndJob(db, {
        request: {
          type: status === 'COMPLETED' ? 'REGENERATE_IMAGE' : 'GENERATE_IMAGE',
          project_id: video.project_id,
          video_id: videoId,
          scene_id: scene.id,
        },
        kind: 'image',
        driver,
        prompt,
        orientation,
        project_id: video.project_id,
        extra: {
          target: { type: 'scene', scene_id: scene.id, slot: 'image' },
          model_label: modelLabel,
          // Flow Agent gets mentions through its batch message instead (see the coordinator).
          ingredients: driver === 'click' ? withMentionedCharacters(db, video.project_id, prompt, refs.refs) : refs.refs,
        },
      }),
    );
    markSceneSlotProcessing(db, scene, orientation, 'image');
  }
  return { queued, skipped };
}

/**
 * Queue an upload of a local image through Flow's upload button. The result
 * becomes the entity's reference image or the scene's image.
 */
export async function queueUpload(
  db: Database,
  project: Project,
  input: z.output<typeof UploadRequestSchema>,
): Promise<QueueJob> {
  const upload = await localImageFile(input.path);
  const info = await readImageInfo(input.path);
  const orientation: Orientation = input.orientation ?? (info.height > info.width ? 'VERTICAL' : 'HORIZONTAL');
  let target: { type: 'entity'; entity_id: string } | { type: 'scene'; scene_id: string; slot: 'image' } | null = null;
  if (input.entity_id) {
    if (!listProjectEntities(db, project.id).some((entity) => entity.id === input.entity_id)) {
      throw new HttpError(400, 'entity_id is not linked to this project');
    }
    if (!getEntity(db, input.entity_id)) throw notFound('Entity');
    target = { type: 'entity', entity_id: input.entity_id };
  } else if (input.scene_id) {
    const scene = getScene(db, input.scene_id);
    const video = scene ? getVideo(db, scene.video_id) : undefined;
    if (!scene || video?.project_id !== project.id) throw new HttpError(400, 'scene_id is not in this project');
    target = { type: 'scene', scene_id: scene.id, slot: 'image' };
    markSceneSlotProcessing(db, scene, orientation, 'image');
  }
  return createRequestAndJob(db, {
    request: null,
    kind: 'upload',
    driver: 'click',
    prompt: '',
    orientation,
    project_id: project.id,
    extra: { target, upload },
  });
}
