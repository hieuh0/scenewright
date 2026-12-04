import type { Database } from 'better-sqlite3';
import type { FlowCharacter } from '@scenewright/shared';
import { nowIso } from '../db/database.js';

/** Record (or replace) the Flow character an entity has in a project. */
export function upsertFlowCharacter(
  db: Database,
  input: { project_id: string; character_id: string; flow_character_id: string; name: string; voice: string | null; job_id: string | null },
): FlowCharacter {
  const now = nowIso();
  db.prepare(
    `INSERT INTO flow_character (project_id, character_id, flow_character_id, name, voice, job_id, created_at, updated_at)
     VALUES (@project_id, @character_id, @flow_character_id, @name, @voice, @job_id, @now, @now)
     ON CONFLICT (project_id, character_id) DO UPDATE SET
       flow_character_id = excluded.flow_character_id, name = excluded.name, voice = excluded.voice,
       job_id = excluded.job_id, updated_at = excluded.updated_at`,
  ).run({ ...input, now });
  const saved = getFlowCharacter(db, input.project_id, input.character_id);
  if (!saved) throw new Error('Flow character vanished after write');
  return saved;
}

export function getFlowCharacter(db: Database, projectId: string, characterId: string): FlowCharacter | undefined {
  return db.prepare('SELECT * FROM flow_character WHERE project_id = ? AND character_id = ?').get(projectId, characterId) as
    | FlowCharacter
    | undefined;
}

/** Forget a Flow character that was moved to Flow's trash. */
export function deleteFlowCharacter(db: Database, projectId: string, flowCharacterId: string): boolean {
  return db.prepare('DELETE FROM flow_character WHERE project_id = ? AND flow_character_id = ?').run(projectId, flowCharacterId).changes > 0;
}

export function listFlowCharacters(db: Database, projectId: string): FlowCharacter[] {
  return db.prepare('SELECT * FROM flow_character WHERE project_id = ? ORDER BY created_at, rowid').all(projectId) as FlowCharacter[];
}
