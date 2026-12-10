import { randomUUID } from 'node:crypto';
import type { Database } from 'better-sqlite3';
import type { Orientation } from '@scenewright/shared';
import { nowIso } from '../db/database.js';

export type FlowAssetRole = 'reference' | 'scene_image' | 'scene_video' | 'upload' | 'extra';
export type FlowAssetFlag = 'extra' | 'mismatch' | 'duplicate_title';

export interface FlowAsset {
  id: string;
  project_id: string;
  media_id: string;
  title: string | null;
  kind: 'image' | 'video';
  role: FlowAssetRole;
  character_id: string | null;
  scene_id: string | null;
  orientation: Orientation | null;
  job_id: string | null;
  local_path: string | null;
  width: number | null;
  height: number | null;
  flag: FlowAssetFlag | null;
  created_at: string;
  updated_at: string;
}

export interface NewFlowAsset {
  project_id: string;
  media_id: string;
  title: string | null;
  kind: 'image' | 'video';
  role: FlowAssetRole;
  character_id?: string | null;
  scene_id?: string | null;
  orientation?: Orientation | null;
  job_id?: string | null;
  local_path?: string | null;
  width?: number | null;
  height?: number | null;
  flag?: FlowAssetFlag | null;
}

/** Insert or refresh the asset for (project, media id). */
export function upsertFlowAsset(db: Database, input: NewFlowAsset): FlowAsset {
  const now = nowIso();
  db.prepare(
    `INSERT INTO flow_asset (id, project_id, media_id, title, kind, role, character_id, scene_id, orientation, job_id,
       local_path, width, height, flag, created_at, updated_at)
     VALUES (@id, @project_id, @media_id, @title, @kind, @role, @character_id, @scene_id, @orientation, @job_id,
       @local_path, @width, @height, @flag, @now, @now)
     ON CONFLICT(project_id, media_id) DO UPDATE SET
       title = COALESCE(excluded.title, title), kind = excluded.kind, role = excluded.role,
       character_id = COALESCE(excluded.character_id, character_id), scene_id = COALESCE(excluded.scene_id, scene_id),
       orientation = COALESCE(excluded.orientation, orientation), job_id = COALESCE(excluded.job_id, job_id),
       local_path = COALESCE(excluded.local_path, local_path), width = COALESCE(excluded.width, width),
       height = COALESCE(excluded.height, height), flag = excluded.flag, updated_at = excluded.updated_at`,
  ).run({
    id: randomUUID(),
    now,
    project_id: input.project_id,
    media_id: input.media_id,
    title: input.title,
    kind: input.kind,
    role: input.role,
    character_id: input.character_id ?? null,
    scene_id: input.scene_id ?? null,
    orientation: input.orientation ?? null,
    job_id: input.job_id ?? null,
    local_path: input.local_path ?? null,
    width: input.width ?? null,
    height: input.height ?? null,
    flag: input.flag ?? null,
  });
  const asset = db
    .prepare('SELECT * FROM flow_asset WHERE project_id = ? AND media_id = ?')
    .get(input.project_id, input.media_id) as FlowAsset | undefined;
  if (!asset) throw new Error(`Flow asset ${input.media_id} vanished after write`);
  return asset;
}

export function getFlowAsset(db: Database, id: string): FlowAsset | undefined {
  return db.prepare('SELECT * FROM flow_asset WHERE id = ?').get(id) as FlowAsset | undefined;
}

export function listFlowAssets(db: Database, projectId: string): FlowAsset[] {
  return db
    .prepare('SELECT * FROM flow_asset WHERE project_id = ? ORDER BY created_at, rowid')
    .all(projectId) as FlowAsset[];
}

/** Newest reference image of an entity in a project. */
export function referenceAssetFor(db: Database, projectId: string, characterId: string): FlowAsset | undefined {
  return db
    .prepare(
      `SELECT * FROM flow_asset WHERE project_id = ? AND character_id = ? AND role IN ('reference','upload')
       ORDER BY created_at DESC, rowid DESC LIMIT 1`,
    )
    .get(projectId, characterId) as FlowAsset | undefined;
}

/** Newest asset holding a scene's image or video in one orientation. */
export function sceneAssetFor(
  db: Database,
  sceneId: string,
  role: 'scene_image' | 'scene_video',
  orientation: Orientation,
): FlowAsset | undefined {
  return db
    .prepare(
      `SELECT * FROM flow_asset WHERE scene_id = ? AND role IN (?, 'upload') AND orientation IS ?
         AND (flag IS NULL OR flag = 'duplicate_title')
       ORDER BY created_at DESC, rowid DESC LIMIT 1`,
    )
    .get(sceneId, role, orientation) as FlowAsset | undefined;
}

export function setFlowAssetTitle(db: Database, id: string, title: string): void {
  db.prepare('UPDATE flow_asset SET title = ?, updated_at = ? WHERE id = ?').run(title, nowIso(), id);
}

/**
 * Flow Agent finds reference images by title, so two references with the same
 * title (case-insensitive) for different entities are ambiguous. Flag every
 * reference in the project whose title is shared, and clear the flag on the
 * rest. Returns the flagged asset ids.
 */
export function refreshReferenceTitleFlags(db: Database, projectId: string): string[] {
  return db.transaction(() => {
    const refs = db
      .prepare(
        `SELECT id, character_id, lower(trim(title)) AS key FROM flow_asset
         WHERE project_id = ? AND role IN ('reference','upload') AND character_id IS NOT NULL AND title IS NOT NULL`,
      )
      .all(projectId) as { id: string; character_id: string; key: string }[];
    const owners = new Map<string, Set<string>>();
    for (const ref of refs) owners.set(ref.key, (owners.get(ref.key) ?? new Set()).add(ref.character_id));
    const flagged = refs.filter((ref) => (owners.get(ref.key)?.size ?? 0) > 1).map((ref) => ref.id);
    const now = nowIso();
    const update = db.prepare('UPDATE flow_asset SET flag = ?, updated_at = ? WHERE id = ?');
    for (const ref of refs) {
      const flag = flagged.includes(ref.id) ? 'duplicate_title' : null;
      update.run(flag, now, ref.id);
    }
    return flagged;
  })();
}

export function getFlowProjectId(db: Database, projectId: string): string | undefined {
  const row = db.prepare('SELECT flow_project_id FROM flow_project_link WHERE project_id = ?').get(projectId) as
    | { flow_project_id: string }
    | undefined;
  return row?.flow_project_id;
}

export function setFlowProjectId(db: Database, projectId: string, flowProjectId: string): void {
  db.prepare(
    `INSERT INTO flow_project_link (project_id, flow_project_id, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(project_id) DO UPDATE SET flow_project_id = excluded.flow_project_id, updated_at = excluded.updated_at`,
  ).run(projectId, flowProjectId, nowIso());
}

/**
 * Another Flow image of the project with the same title (case-insensitive) and
 * a different media id. Flow's asset picker finds attachments by title and an
 * edited image keeps its source's title (seen 04/12), so such a title cannot
 * name one image.
 */
export function assetSharingTitle(db: Database, projectId: string, title: string, mediaId: string): FlowAsset | undefined {
  // Frames and ingredients are images and the picker tells "<title> Image" from "<title> Video":
  // only another image makes a title ambiguous (Flow titles a video like a nearby image, seen 10/12).
  return db
    .prepare(
      `SELECT * FROM flow_asset WHERE project_id = ? AND kind = 'image' AND lower(trim(title)) = lower(trim(?)) AND media_id != ?
       ORDER BY created_at DESC LIMIT 1`,
    )
    .get(projectId, title, mediaId) as FlowAsset | undefined;
}
