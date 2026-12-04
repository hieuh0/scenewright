import { randomUUID } from 'node:crypto';
import type { Database } from 'better-sqlite3';
import type { Entity, EntityCreateSchema, EntityUpdate, Material, Project } from '@scenewright/shared';
import type { z } from 'zod';
import { HttpError } from '../http/errors.js';
import { insertEntity, linkEntity, updateEntity } from '../repositories/entity-repository.js';
import { findMaterial } from '../repositories/material-repository.js';
import { buildEntityProfile } from '../prompts/entity-profile.js';
import { slugify } from '../prompts/slugify.js';

export type ValidEntityInput = z.output<typeof EntityCreateSchema>;

/** Slug used to reference an entity from scenes; names without any ASCII letter get a unique fallback. */
export function entitySlug(name: string): string {
  return slugify(name) || `entity_${randomUUID().slice(0, 8)}`;
}

export function requireProjectMaterial(db: Database, project: Project): Material {
  const material = findMaterial(db, project.material);
  if (!material) {
    throw new HttpError(409, `Project material '${project.material}' does not exist`);
  }
  return material;
}

/** True when another entity in any of the given projects already uses `slug`. */
function slugTaken(db: Database, projectIds: string[], slug: string, exceptEntityId?: string): boolean {
  if (projectIds.length === 0) return false;
  const placeholders = projectIds.map(() => '?').join(', ');
  const row = db
    .prepare(
      `SELECT 1 FROM character c JOIN project_character pc ON pc.character_id = c.id
       WHERE pc.project_id IN (${placeholders}) AND c.slug = ? AND c.id <> ? LIMIT 1`,
    )
    .get(...projectIds, slug, exceptEntityId ?? '');
  return row !== undefined;
}

function projectsOfEntity(db: Database, entityId: string): string[] {
  return (
    db.prepare('SELECT project_id FROM project_character WHERE character_id = ?').all(entityId) as {
      project_id: string;
    }[]
  ).map((row) => row.project_id);
}

/**
 * Create entities for a project: build each description and reference-image
 * prompt from the project's story and material, then insert and link them.
 * Slugs must be unique within the project. Runs inside the caller's
 * transaction when there is one.
 */
export function createProjectEntities(
  db: Database,
  project: Project,
  inputs: readonly ValidEntityInput[],
): Entity[] {
  const material = requireProjectMaterial(db, project);
  const slugs = inputs.map((input) => entitySlug(input.name));
  const duplicates = [...new Set(slugs.filter((slug, index) => slugs.indexOf(slug) !== index))];
  if (duplicates.length > 0) {
    throw new HttpError(400, `Duplicate entity slugs: ${duplicates.join(', ')}`);
  }
  const taken = slugs.filter((slug) => slugTaken(db, [project.id], slug));
  if (taken.length > 0) {
    throw new HttpError(409, `Entity slugs already used in this project: ${taken.join(', ')}`);
  }

  return db.transaction(() =>
    inputs.map((input, index) => {
      const profile = buildEntityProfile({
        name: input.name,
        description: input.description,
        story: project.story,
        entityType: input.entity_type,
        material,
      });
      const entity = insertEntity(db, {
        name: input.name,
        slug: slugs[index] ?? entitySlug(input.name),
        entity_type: input.entity_type,
        description: profile.description,
        image_prompt: profile.image_prompt,
        voice_description: input.voice_description,
        personality: input.personality,
        flow_voice: input.flow_voice,
        voice_style: input.voice_style,
      });
      linkEntity(db, project.id, entity.id);
      return entity;
    }),
  )();
}

/** Link an existing entity to another project, keeping slugs unique there. */
export function linkExistingEntity(db: Database, projectId: string, entity: Entity): void {
  if (slugTaken(db, [projectId], entity.slug, entity.id)) {
    throw new HttpError(409, `Entity slug '${entity.slug}' already used in this project`);
  }
  linkEntity(db, projectId, entity.id);
}

/**
 * Apply a manual edit. Description and image prompt are stored as given;
 * renaming re-derives the slug and keeps it unique in every linked project.
 */
export function editEntity(db: Database, entity: Entity, patch: EntityUpdate): Entity | undefined {
  if (patch.name === undefined) return updateEntity(db, entity.id, patch);
  const slug = slugify(patch.name) || entity.slug;
  if (slug !== entity.slug && slugTaken(db, projectsOfEntity(db, entity.id), slug, entity.id)) {
    throw new HttpError(409, `Entity slug '${slug}' already used in a linked project`);
  }
  return updateEntity(db, entity.id, { ...patch, slug });
}
