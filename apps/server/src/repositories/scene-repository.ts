import { randomUUID } from 'node:crypto';
import type { Database } from 'better-sqlite3';
import type { ChainType, Scene, SceneSource, SceneUpdate } from '@scenewright/shared';
import { nowIso } from '../db/database.js';
import { parseJsonColumn, toSql, updateRow } from './sql.js';

type SceneRow = Omit<Scene, 'character_names'> & { character_names: string | null };

const isStringArray = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((item) => typeof item === 'string');

function toScene(row: SceneRow): Scene {
  return { ...row, character_names: parseJsonColumn(row.character_names, isStringArray) };
}

function encodeNames(names: string[] | null | undefined): string | null | undefined {
  if (names === undefined) return undefined;
  return names && names.length > 0 ? JSON.stringify(names) : null;
}

export interface NewScene {
  video_id: string;
  display_order: number;
  prompt: string;
  image_prompt?: string | undefined;
  video_prompt?: string | undefined;
  transition_prompt?: string | undefined;
  narrator_text?: string | undefined;
  character_names?: string[] | undefined;
  parent_scene_id?: string | undefined;
  chain_type: ChainType;
  source: SceneSource;
}

export function insertScene(db: Database, input: NewScene): Scene {
  const id = randomUUID();
  const now = nowIso();
  db.prepare(
    `INSERT INTO scene (id, video_id, display_order, prompt, image_prompt, video_prompt, transition_prompt,
       narrator_text, character_names, parent_scene_id, chain_type, source, created_at, updated_at)
     VALUES (@id, @video_id, @display_order, @prompt, @image_prompt, @video_prompt, @transition_prompt,
       @narrator_text, @character_names, @parent_scene_id, @chain_type, @source, @now, @now)`,
  ).run({
    id,
    now,
    video_id: input.video_id,
    display_order: input.display_order,
    prompt: input.prompt,
    image_prompt: toSql(input.image_prompt),
    video_prompt: toSql(input.video_prompt),
    transition_prompt: toSql(input.transition_prompt),
    narrator_text: toSql(input.narrator_text),
    character_names: toSql(encodeNames(input.character_names)),
    parent_scene_id: toSql(input.parent_scene_id),
    chain_type: input.chain_type,
    source: input.source,
  });
  const scene = getScene(db, id);
  if (!scene) throw new Error(`Scene ${id} vanished after write`);
  return scene;
}

export function getScene(db: Database, id: string): Scene | undefined {
  const row = db.prepare('SELECT * FROM scene WHERE id = ?').get(id) as SceneRow | undefined;
  return row ? toScene(row) : undefined;
}

export function listScenes(db: Database, videoId: string): Scene[] {
  const rows = db
    .prepare('SELECT * FROM scene WHERE video_id = ? ORDER BY display_order, created_at, rowid')
    .all(videoId) as SceneRow[];
  return rows.map(toScene);
}

export function nextSceneOrder(db: Database, videoId: string): number {
  const row = db.prepare('SELECT MAX(display_order) AS max FROM scene WHERE video_id = ?').get(videoId) as {
    max: number | null;
  };
  return row.max === null ? 0 : row.max + 1;
}

/** Make room at `fromOrder` by moving that scene and every later one down by one. */
export function shiftScenesFrom(db: Database, videoId: string, fromOrder: number): void {
  db.prepare(
    'UPDATE scene SET display_order = display_order + 1, updated_at = ? WHERE video_id = ? AND display_order >= ?',
  ).run(nowIso(), videoId, fromOrder);
}

export function updateScene(db: Database, id: string, patch: SceneUpdate): Scene | undefined {
  const { character_names, ...rest } = patch;
  const row = { ...rest, character_names: encodeNames(character_names) };
  return updateRow(db, 'scene', id, row) ? getScene(db, id) : undefined;
}

export function deleteScene(db: Database, id: string): boolean {
  return db.prepare('DELETE FROM scene WHERE id = ?').run(id).changes > 0;
}

/** Delete every scene of `source` in a video, then renumber the rest 0, 1, 2, ... */
export function deleteScenesBySource(
  db: Database,
  videoId: string,
  source: SceneSource,
): { deleted: number; remaining: number } {
  return db.transaction(() => {
    const deleted = db.prepare('DELETE FROM scene WHERE video_id = ? AND source = ?').run(videoId, source).changes;
    const remaining = listScenes(db, videoId);
    const setOrder = db.prepare('UPDATE scene SET display_order = ?, updated_at = ? WHERE id = ?');
    const now = nowIso();
    remaining.forEach((scene, index) => {
      if (scene.display_order !== index) setOrder.run(index, now, scene.id);
    });
    return { deleted, remaining: remaining.length };
  })();
}
