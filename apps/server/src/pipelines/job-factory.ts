import { randomUUID } from 'node:crypto';
import type { Database } from 'better-sqlite3';
import { mentionedNames } from '@scenewright/shared';
import type {
  Driver,
  Entity,
  FlowAssetRef,
  Orientation,
  ProviderJobKind,
  QueueJob,
  RequestType,
} from '@scenewright/shared';
import { nowIso } from '../db/database.js';
import { HttpError } from '../http/errors.js';
import { listProjectEntities } from '../repositories/entity-repository.js';
import { referenceAssetFor } from '../repositories/flow-asset-repository.js';
import { getFlowCharacter, listFlowCharacters } from '../repositories/flow-character-repository.js';
import { insertQueueJob } from '../repositories/queue-job-repository.js';
import { slugify } from '../prompts/slugify.js';
import { IMAGE_MODELS, VIDEO_MODELS, getModelCatalog } from '../services/model-catalog.js';
import type { JobExtraInput } from '../queue/job-extra.js';

export interface Skipped {
  id: string;
  reason: string;
}

export interface QueuedResult {
  queued: QueueJob[];
  skipped: Skipped[];
  /** Queued items that will run but probably not as intended; each says why. */
  warnings?: Skipped[];
}

/** Create the `request` row a pipeline step answers to, then its queue job. */
export function createRequestAndJob(
  db: Database,
  input: {
    request: {
      type: RequestType;
      project_id: string;
      video_id?: string | null;
      scene_id?: string | null;
      character_id?: string | null;
      edit_prompt?: string | null;
      source_media_id?: string | null;
    } | null;
    kind: ProviderJobKind;
    driver: Driver;
    prompt: string;
    orientation: Orientation | null;
    project_id: string;
    extra: JobExtraInput;
  },
): QueueJob {
  return db.transaction(() => {
    let requestId: string | null = null;
    if (input.request) {
      requestId = randomUUID();
      const now = nowIso();
      db.prepare(
        `INSERT INTO request (id, project_id, video_id, scene_id, character_id, type, orientation, status,
           edit_prompt, source_media_id, provider, created_at, updated_at)
         VALUES (@id, @project_id, @video_id, @scene_id, @character_id, @type, @orientation, 'PENDING',
           @edit_prompt, @source_media_id, 'flow', @now, @now)`,
      ).run({
        id: requestId,
        now,
        project_id: input.request.project_id,
        video_id: input.request.video_id ?? null,
        scene_id: input.request.scene_id ?? null,
        character_id: input.request.character_id ?? null,
        type: input.request.type,
        orientation: input.orientation,
        edit_prompt: input.request.edit_prompt ?? null,
        source_media_id: input.request.source_media_id ?? null,
      });
    }
    return insertQueueJob(db, {
      kind: input.kind,
      driver: input.driver,
      prompt: input.prompt,
      orientation: input.orientation,
      project_id: input.project_id,
      request_id: requestId,
      extra: { ...input.extra },
    });
  })();
}

/** True while a request for this entity or scene slot is still open. */
export function hasOpenRequest(
  db: Database,
  where: { character_id?: string; scene_id?: string; orientation?: Orientation; types: readonly RequestType[] },
): boolean {
  const types = where.types.map(() => '?').join(',');
  const params: unknown[] = [...where.types];
  let sql = `SELECT 1 FROM request WHERE status IN ('PENDING','PROCESSING') AND type IN (${types})`;
  if (where.character_id) {
    sql += ' AND character_id = ?';
    params.push(where.character_id);
  }
  if (where.scene_id) {
    sql += ' AND scene_id = ?';
    params.push(where.scene_id);
  }
  if (where.orientation) {
    sql += ' AND orientation = ?';
    params.push(where.orientation);
  }
  return db.prepare(`${sql} LIMIT 1`).get(...params) !== undefined;
}

/** The Flow UI label of a model id or label; defaults to the catalog default. */
export function resolveModelLabel(db: Database, kind: 'image' | 'video', requested?: string): string {
  const models = kind === 'image' ? IMAGE_MODELS : VIDEO_MODELS;
  if (requested) {
    const model = models.find((m) => m.ui_label === requested || m.id === requested);
    if (!model) throw new HttpError(400, `Unknown ${kind} model '${requested}'`);
    return model.ui_label;
  }
  const catalog = getModelCatalog(db);
  const id = kind === 'image' ? catalog.default_image_model : catalog.default_video_model;
  return models.find((m) => m.id === id)?.ui_label ?? (models[0]?.ui_label as string);
}

/**
 * The project's Flow characters a prompt mentions as `@<name>`, added to
 * `refs` when missing: the click driver types each mention as a Flow mention,
 * which works in every composer mode (seen 04/12, Frames included).
 */
export function withMentionedCharacters(db: Database, projectId: string, prompt: string, refs: readonly FlowAssetRef[] = []): FlowAssetRef[] {
  const characters = listFlowCharacters(db, projectId);
  const named = mentionedNames(prompt, characters.map((fc) => fc.name));
  const out = [...refs];
  for (const name of named) {
    if (!out.some((ref) => ref.character && ref.title === name)) out.push({ name, title: name, media_id: null, character: true });
  }
  return out;
}

export function findEntityByName(entities: Entity[], name: string): Entity | undefined {
  const key = name.trim().toLowerCase();
  const slug = slugify(name);
  return entities.find((e) => e.name.trim().toLowerCase() === key || e.slug === slug);
}

/**
 * The references for a scene's `character_names`: the entity's Flow character
 * when it has one and `characters` is set (the click driver picks it from the
 * Characters tab, so look and voice carry over), otherwise its reference image
 * by Flow title. Fails
 * with a readable reason when a name is unknown, has no reference in Flow yet,
 * or, for Flow Agent (no `characters`), has a title shared with another entity: Flow Agent picks by
 * title only, while the click driver picks a reference by its picture (its media id).
 */
export function resolveReferences(
  db: Database,
  projectId: string,
  names: readonly string[],
  options: { characters?: boolean } = {},
): { ok: true; refs: FlowAssetRef[] } | { ok: false; reason: string } {
  const entities = listProjectEntities(db, projectId);
  const refs: FlowAssetRef[] = [];
  for (const name of names) {
    const entity = findEntityByName(entities, name);
    if (!entity) return { ok: false, reason: `unknown entity "${name}"` };
    const character = options.characters ? getFlowCharacter(db, projectId, entity.id) : undefined;
    if (character) {
      if (!refs.some((ref) => ref.character && ref.title === character.name)) {
        refs.push({ name: entity.name, title: character.name, media_id: null, character: true });
      }
      continue;
    }
    const asset = referenceAssetFor(db, projectId, entity.id);
    if (!asset?.title && !options.characters && getFlowCharacter(db, projectId, entity.id)) {
      return { ok: false, reason: `"${entity.name}" is a Flow character with no reference image; Flow Agent cannot attach a Flow character, use driver "click"` };
    }
    if (!asset?.title) return { ok: false, reason: `"${entity.name}" has no reference image in Flow yet` };
    if (asset.flag === 'duplicate_title' && !options.characters) {
      return { ok: false, reason: `the Flow title of "${entity.name}"'s reference is not unique; rename it in Flow and PATCH /flow-assets/${asset.id}` };
    }
    if (!refs.some((ref) => ref.media_id === asset.media_id)) {
      refs.push({ name: entity.name, title: asset.title, media_id: asset.media_id });
    }
  }
  return { ok: true, refs };
}
