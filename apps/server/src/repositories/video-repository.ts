import { randomUUID } from 'node:crypto';
import type { Database } from 'better-sqlite3';
import type { Video, VideoUpdate } from '@scenewright/shared';
import { nowIso } from '../db/database.js';
import { toSql, updateRow } from './sql.js';

export interface NewVideo {
  project_id: string;
  title: string;
  description?: string | undefined;
  display_order: number;
  orientation?: Video['orientation'] | undefined;
  target_duration_s?: number | undefined;
}

export function insertVideo(db: Database, input: NewVideo): Video {
  const id = randomUUID();
  const now = nowIso();
  db.prepare(
    `INSERT INTO video (id, project_id, title, description, display_order, orientation, target_duration_s,
       created_at, updated_at)
     VALUES (@id, @project_id, @title, @description, @display_order, @orientation, @target_duration_s, @now, @now)`,
  ).run({
    id,
    now,
    project_id: input.project_id,
    title: input.title,
    display_order: input.display_order,
    description: toSql(input.description),
    orientation: toSql(input.orientation),
    target_duration_s: toSql(input.target_duration_s),
  });
  const video = getVideo(db, id);
  if (!video) throw new Error(`Video ${id} vanished after write`);
  return video;
}

export function getVideo(db: Database, id: string): Video | undefined {
  return db.prepare('SELECT * FROM video WHERE id = ?').get(id) as Video | undefined;
}

export function listVideos(db: Database, projectId: string): Video[] {
  return db
    .prepare('SELECT * FROM video WHERE project_id = ? ORDER BY display_order, created_at, rowid')
    .all(projectId) as Video[];
}

export function nextVideoOrder(db: Database, projectId: string): number {
  const row = db.prepare('SELECT MAX(display_order) AS max FROM video WHERE project_id = ?').get(projectId) as {
    max: number | null;
  };
  return row.max === null ? 0 : row.max + 1;
}

export function updateVideo(db: Database, id: string, patch: VideoUpdate): Video | undefined {
  return updateRow(db, 'video', id, patch) ? getVideo(db, id) : undefined;
}

export function deleteVideo(db: Database, id: string): boolean {
  return db.prepare('DELETE FROM video WHERE id = ?').run(id).changes > 0;
}
