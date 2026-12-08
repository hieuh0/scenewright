import { z } from 'zod';
import type { Database } from 'better-sqlite3';
import { CharacterViewSchema, FLOW_MEDIA_ID, IdSchema, type Project, type QueueJob } from '@scenewright/shared';
import { HttpError } from '../http/errors.js';
import { listProjectEntities } from '../repositories/entity-repository.js';
import { referenceAssetFor } from '../repositories/flow-asset-repository.js';
import { getFlowCharacter, listFlowCharacters } from '../repositories/flow-character-repository.js';
import { parseJobExtra } from '../queue/job-extra.js';
import { createRequestAndJob, type QueuedResult, type Skipped } from './job-factory.js';

export const FlowCharactersRequestSchema = z.strictObject({
  entity_ids: z.array(IdSchema).min(1).optional(),
  /** Extra pictures Flow makes on each character page before it is saved, in this order. */
  views: z.array(CharacterViewSchema).max(2).refine((views) => new Set(views).size === views.length, 'each view at most once').default([]),
});

export const DiscardFlowCharacterRequestSchema = z.strictObject({
  /** The id in the character's Flow page URL. */
  flow_character_id: z.string().regex(FLOW_MEDIA_ID, 'expected the uuid from the character page URL'),
  /** The name its card shows in Flow's Characters list ("Untitled character" for an unnamed draft). */
  name: z.string().trim().min(1).max(100),
});

/**
 * Queue moving one Flow character to Flow's trash (a draft left by a failed
 * job, or one made twice). Flow keeps it in the trash, so it can be restored.
 */
export function queueDiscardFlowCharacter(db: Database, project: Project, input: z.output<typeof DiscardFlowCharacterRequestSchema>): QueueJob {
  return createRequestAndJob(db, {
    request: null,
    kind: 'character',
    driver: 'click',
    prompt: '',
    orientation: null,
    project_id: project.id,
    extra: { character: { name: input.name, personality: null, voice: null, voice_style: null, discard_id: input.flow_character_id } },
  });
}

/**
 * What "Create body" draws: the character alone, head to toe, in its look and
 * outfit. The stored description ("<name>: <look> Story context: <story>")
 * is cut down to the look: the story made Flow draw a whole scene (04/12).
 */
export function bodyPrompt(entity: { name: string; description: string | null }): string {
  const prefix = `${entity.name}: `;
  let look = (entity.description ?? '').split(' Story context: ')[0]!.trim();
  if (look.startsWith(prefix)) look = look.slice(prefix.length).trim();
  return `Full body view of ${entity.name} alone, head to toe, standing, on a plain neutral background, no other characters or props. ${look || 'Same look and outfit as the portrait.'}`;
}

/** Entity types that speak and act: they get a Flow character; places and props keep a plain reference image. */
export const CHARACTER_TYPES = new Set(['character', 'creature']);

export function openCharacterJob(db: Database, projectId: string, entityId: string): boolean {
  const rows = db
    .prepare(`SELECT extra FROM provider_job WHERE project_id = ? AND kind = 'character' AND status IN ('QUEUED','CLAIMED','RUNNING')`)
    .all(projectId) as { extra: string | null }[];
  return rows.some((row) => {
    const target = parseJobExtra(row.extra ? JSON.parse(row.extra) : null)?.target;
    return target?.type === 'flow_character' && target.entity_id === entityId;
  });
}

/**
 * Queue one `character` job per character of the project: the extension makes
 * a Flow character, with its name, personality and voice, from the entity's
 * reference image when one is in Flow, otherwise by drawing it on Flow's
 * character page from the entity's image prompt (look and project style).
 * Characters then need no separate reference image.
 */
export function queueFlowCharacters(db: Database, project: Project, input: z.output<typeof FlowCharactersRequestSchema>): QueuedResult {
  const wanted = input.entity_ids ? new Set(input.entity_ids) : null;
  const entities = listProjectEntities(db, project.id).filter((entity) => (wanted ? wanted.has(entity.id) : CHARACTER_TYPES.has(entity.entity_type)));
  if (wanted && entities.length !== wanted.size) throw new HttpError(400, 'Some entity_ids are not linked to this project');
  const taken = new Map(listFlowCharacters(db, project.id).map((fc) => [fc.name.trim().toLowerCase(), fc.character_id]));
  const queued: QueueJob[] = [];
  const skipped: Skipped[] = [];
  for (const entity of entities) {
    if (openCharacterJob(db, project.id, entity.id)) {
      skipped.push({ id: entity.id, reason: 'a Flow character is already queued' });
      continue;
    }
    const existing = getFlowCharacter(db, project.id, entity.id);
    if (existing) {
      // Two Flow characters with one name would make every later pick ambiguous.
      skipped.push({
        id: entity.id,
        reason: `entity already has a Flow character (${existing.flow_character_id}); to make a new one, first POST /projects/${project.id}/flow-characters/discard with that id and the name "${existing.name}"`,
      });
      continue;
    }
    const owner = taken.get(entity.name.trim().toLowerCase());
    if (owner && owner !== entity.id) {
      skipped.push({ id: entity.id, reason: `another entity already has a Flow character named "${entity.name}"; rename one` });
      continue;
    }
    // A reference image already in Flow is used as is; otherwise Flow draws the character from its look.
    const reference = referenceAssetFor(db, project.id, entity.id);
    const describe = reference?.title ? null : entity.image_prompt?.trim() || null;
    if (!reference?.title && !describe) {
      skipped.push({ id: entity.id, reason: 'entity has neither a reference image in Flow nor an image_prompt to draw it from' });
      continue;
    }
    if (reference?.title && reference.flag === 'duplicate_title') {
      skipped.push({ id: entity.id, reason: `the Flow title of the reference is not unique; rename it in Flow and PATCH /flow-assets/${reference.id}` });
      continue;
    }
    queued.push(
      createRequestAndJob(db, {
        request: null,
        kind: 'character',
        driver: 'click',
        prompt: '',
        orientation: null,
        project_id: project.id,
        extra: {
          target: { type: 'flow_character', entity_id: entity.id },
          source: reference?.title ? { name: entity.name, title: reference.title, media_id: reference.media_id } : null,
          character: {
            name: entity.name,
            personality: entity.personality,
            voice: entity.flow_voice,
            voice_style: entity.voice_style,
            views: input.views,
            body_prompt: input.views.includes('body') ? bodyPrompt(entity) : null,
            describe,
          },
        },
      }),
    );
  }
  return { queued, skipped };
}
