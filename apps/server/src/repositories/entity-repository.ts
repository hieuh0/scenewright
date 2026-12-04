import { randomUUID } from 'node:crypto';
import type { Database } from 'better-sqlite3';
import type { Entity, EntityType, EntityUpdate } from '@scenewright/shared';
import { nowIso } from '../db/database.js';
import { toSql, updateRow } from './sql.js';

export interface NewEntity {
  name: string;
  slug: string;
  entity_type: EntityType;
  description: string;
  image_prompt: string;
  voice_description?: string | undefined;
  personality?: string | undefined;
  flow_voice?: string | undefined;
  voice_style?: string | undefined;
}

export function insertEntity(db: Database, input: NewEntity): Entity {
  const id = randomUUID();
  const now = nowIso();
  db.prepare(
    `INSERT INTO character (id, name, slug, entity_type, description, image_prompt, voice_description,
       personality, flow_voice, voice_style, created_at, updated_at)
     VALUES (@id, @name, @slug, @entity_type, @description, @image_prompt, @voice_description,
       @personality, @flow_voice, @voice_style, @now, @now)`,
  ).run({
    ...input,
    id,
    now,
    voice_description: toSql(input.voice_description),
    personality: toSql(input.personality),
    flow_voice: toSql(input.flow_voice),
    voice_style: toSql(input.voice_style),
  });
  const entity = getEntity(db, id);
  if (!entity) throw new Error(`Entity ${id} vanished after write`);
  return entity;
}

export function getEntity(db: Database, id: string): Entity | undefined {
  return db.prepare('SELECT * FROM character WHERE id = ?').get(id) as Entity | undefined;
}

/** Entities linked to a project, in creation order. */
export function listProjectEntities(db: Database, projectId: string): Entity[] {
  return db
    .prepare(
      `SELECT c.* FROM character c
       JOIN project_character pc ON pc.character_id = c.id
       WHERE pc.project_id = ?
       ORDER BY c.created_at, c.rowid`,
    )
    .all(projectId) as Entity[];
}

export function linkEntity(db: Database, projectId: string, entityId: string): void {
  db.prepare('INSERT OR IGNORE INTO project_character (project_id, character_id) VALUES (?, ?)').run(
    projectId,
    entityId,
  );
}

export function unlinkEntity(db: Database, projectId: string, entityId: string): boolean {
  return (
    db.prepare('DELETE FROM project_character WHERE project_id = ? AND character_id = ?').run(projectId, entityId)
      .changes > 0
  );
}

export function updateEntity(
  db: Database,
  id: string,
  patch: EntityUpdate & { slug?: string },
): Entity | undefined {
  return updateRow(db, 'character', id, patch) ? getEntity(db, id) : undefined;
}

export function deleteEntity(db: Database, id: string): boolean {
  return db.prepare('DELETE FROM character WHERE id = ?').run(id).changes > 0;
}
