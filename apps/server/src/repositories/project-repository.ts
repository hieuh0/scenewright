import { randomUUID } from 'node:crypto';
import type { Database } from 'better-sqlite3';
import type { Project, ProjectStatus, ProjectUpdate } from '@scenewright/shared';
import { nowIso } from '../db/database.js';
import { toSql, updateRow } from './sql.js';

type ProjectRow = Omit<Project, 'allow_music' | 'allow_voice'> & { allow_music: number; allow_voice: number };

function toProject(row: ProjectRow): Project {
  return { ...row, allow_music: row.allow_music === 1, allow_voice: row.allow_voice === 1 };
}

export type NewProject = Pick<
  Project,
  | 'name'
  | 'language'
  | 'user_paygate_tier'
  | 'material'
  | 'allow_music'
  | 'allow_voice'
  | 'video_model_family'
> & { description?: string | undefined; story?: string | undefined };

export function insertProject(db: Database, input: NewProject): Project {
  const id = randomUUID();
  const now = nowIso();
  db.prepare(
    `INSERT INTO project (id, name, description, story, language, user_paygate_tier, material,
       allow_music, allow_voice, video_model_family, created_at, updated_at)
     VALUES (@id, @name, @description, @story, @language, @user_paygate_tier, @material,
       @allow_music, @allow_voice, @video_model_family, @now, @now)`,
  ).run({
    id,
    now,
    name: input.name,
    description: toSql(input.description),
    story: toSql(input.story),
    language: input.language,
    user_paygate_tier: input.user_paygate_tier,
    material: input.material,
    allow_music: toSql(input.allow_music),
    allow_voice: toSql(input.allow_voice),
    video_model_family: input.video_model_family,
  });
  return requireProject(db, id);
}

export function getProject(db: Database, id: string): Project | undefined {
  const row = db.prepare('SELECT * FROM project WHERE id = ?').get(id) as ProjectRow | undefined;
  return row ? toProject(row) : undefined;
}

function requireProject(db: Database, id: string): Project {
  const project = getProject(db, id);
  if (!project) throw new Error(`Project ${id} vanished after write`);
  return project;
}

/** Newest first. */
export function listProjects(db: Database, status?: ProjectStatus): Project[] {
  const rows = (
    status
      ? db.prepare('SELECT * FROM project WHERE status = ? ORDER BY created_at DESC, rowid DESC').all(status)
      : db.prepare('SELECT * FROM project ORDER BY created_at DESC, rowid DESC').all()
  ) as ProjectRow[];
  return rows.map(toProject);
}

export function updateProject(db: Database, id: string, patch: ProjectUpdate): Project | undefined {
  return updateRow(db, 'project', id, patch) ? getProject(db, id) : undefined;
}

/**
 * Delete a project. SQLite cascades remove its videos, their scenes, its
 * entity links and its requests. Entities linked to no other project are
 * deleted too, since nothing could reach them any more.
 */
export function deleteProject(db: Database, id: string): boolean {
  return db.transaction(() => {
    const orphanIds = (
      db
        .prepare(
          `SELECT pc.character_id AS id FROM project_character pc
           WHERE pc.project_id = ?
             AND NOT EXISTS (SELECT 1 FROM project_character other
                             WHERE other.character_id = pc.character_id AND other.project_id <> pc.project_id)`,
        )
        .all(id) as { id: string }[]
    ).map((row) => row.id);

    const deleted = db.prepare('DELETE FROM project WHERE id = ?').run(id).changes > 0;
    if (!deleted) return false;
    const deleteEntity = db.prepare('DELETE FROM character WHERE id = ?');
    for (const entityId of orphanIds) deleteEntity.run(entityId);
    return true;
  })();
}
