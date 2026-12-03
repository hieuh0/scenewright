import { existsSync, mkdirSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import BetterSqlite3 from 'better-sqlite3';
import type { Database } from 'better-sqlite3';
import { backupsDir, sceneFileName } from '../config/paths.js';
import { nowIso } from '../db/database.js';
import { localMediaPath, isFile } from '../post-production/workspace.js';
import { slugify } from '../prompts/slugify.js';
import { findMaterial } from '../repositories/material-repository.js';

/**
 * One-way import of Flow Kit projects (flow_agent.db) into Scenewright.
 *
 * The source is backed up with SQLite's online backup API before anything is
 * read, and is only ever opened read-only. Projects, their entities, videos and
 * scenes keep their ids. Media that exists as a local file is linked by path;
 * media known only by a signed URL is left empty and recorded in
 * `media_redownload`, because refreshing it would mean calling Flow's RPC,
 * which Scenewright never does. Generation requests and provider jobs are
 * Flow Kit runtime state and are not imported.
 */
export class FlowkitImportError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'FlowkitImportError';
  }
}

export interface ImportOptions {
  /** Flow Kit database path. */
  source: string;
  target: Database;
  /** Default ~/.scenewright/backups. */
  backupDir?: string;
  /** Only these project ids; default every project. */
  projectIds?: readonly string[];
  /** Flow Kit's `output/` directory, searched for downloaded clips. Default: next to the database. */
  flowkitOutputDir?: string;
  now?: () => Date;
}

export interface ProjectImportReport {
  id: string;
  name: string;
  status: 'imported' | 'skipped';
  reason?: string;
  entities: number;
  entities_linked_existing: number;
  videos: number;
  scenes: number;
  local_media: number;
  needs_redownload: number;
  missing_local_files: number;
  warnings: string[];
}

export interface ImportReport {
  source: string;
  backup_path: string;
  projects: ProjectImportReport[];
}

type Row = Record<string, unknown>;

const ENTITY_TYPES = new Set(['character', 'location', 'creature', 'visual_asset', 'generic_troop', 'faction']);
const MEDIA_STATUSES = new Set(['PENDING', 'PROCESSING', 'COMPLETED', 'FAILED']);
const VIDEO_STATUSES = new Set(['DRAFT', 'PROCESSING', 'COMPLETED', 'FAILED']);
const PROJECT_STATUSES = new Set(['ACTIVE', 'ARCHIVED', 'DELETED']);
const TIERS = new Set(['PAYGATE_TIER_ONE', 'PAYGATE_TIER_TWO']);
const FAMILIES = new Set(['veo', 'omni_flash']);
const CHAIN_TYPES = new Set(['ROOT', 'CONTINUATION', 'INSERT']);
const SOURCES = new Set(['root', 'user', 'system']);
const ORIENTATIONS = new Set(['VERTICAL', 'HORIZONTAL']);
const PRIVACY = new Set(['public', 'unlisted', 'private']);

function str(row: Row, key: string): string | null {
  const value = row[key];
  if (value === null || value === undefined) return null;
  const text = typeof value === 'string' ? value : typeof value === 'number' ? String(value) : null;
  return text !== null && text.trim() !== '' ? text : null;
}

function numOrNull(row: Row, key: string): number | null {
  const value = row[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function oneOf(value: string | null, allowed: Set<string>, fallback: string): string {
  return value !== null && allowed.has(value) ? value : fallback;
}

function oneOfOrNull(value: string | null, allowed: Set<string>): string | null {
  return value !== null && allowed.has(value) ? value : null;
}

/** Flow Kit stores second-precision `...Z`; Scenewright uses milliseconds. */
function timestamp(value: string | null, fallback: string): string {
  if (!value) return fallback;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? fallback : parsed.toISOString();
}

/** `flow_agent-YYYYMMDD-HHMMSSZ.db`, with `-N` added when that name is taken. */
function backupPath(dir: string, now: Date): string {
  const stamp = now.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z').replace('T', '-');
  for (let n = 0; ; n += 1) {
    const path = join(dir, n === 0 ? `flow_agent-${stamp}.db` : `flow_agent-${stamp}-${n}.db`);
    if (!existsSync(path)) return path;
  }
}

/**
 * Back up the source with SQLite's backup API, switch the copy to a rollback
 * journal so it is one self-contained file, and check it is sound.
 */
async function backupSource(source: BetterSqlite3.Database, dir: string, now: Date): Promise<string> {
  mkdirSync(dir, { recursive: true });
  const path = backupPath(dir, now);
  await source.backup(path);
  const copy = new BetterSqlite3(path, { fileMustExist: true });
  try {
    copy.pragma('journal_mode = DELETE');
    const check = copy.pragma('quick_check', { simple: true });
    if (check !== 'ok') throw new FlowkitImportError(`Backup ${path} failed its integrity check: ${String(check)}`);
  } finally {
    copy.close();
  }
  return path;
}

interface MediaContext {
  target: Database;
  report: ProjectImportReport;
  insertMarker: BetterSqlite3.Statement;
}

type Owner = 'project' | 'entity' | 'video' | 'scene';

/**
 * Where an imported media reference points after import: an existing local
 * file (by absolute path), or nothing plus a marker explaining why.
 */
function resolveMedia(
  ctx: MediaContext,
  owner: Owner,
  ownerId: string,
  field: string,
  reference: string | null,
  mediaId: string | null,
  /** Local copies to use instead of a remote URL. */
  fallbacks: readonly string[] = [],
): string | null {
  if (!reference) return null;
  const local = localMediaPath(reference);
  if (local !== null && (reference.startsWith('file://') || isAbsolute(reference))) {
    if (isFile(local)) {
      ctx.report.local_media += 1;
      return resolve(local);
    }
    ctx.insertMarker.run(owner, ownerId, field, mediaId, reference, 'MISSING_LOCAL_FILE');
    ctx.report.missing_local_files += 1;
    return null;
  }
  // A signed (possibly expired) URL: use a downloaded copy if Flow Kit kept one.
  const found = fallbacks.find((candidate) => isFile(candidate));
  if (found) {
    ctx.report.local_media += 1;
    return found;
  }
  ctx.insertMarker.run(owner, ownerId, field, mediaId, reference, 'NEEDS_REDOWNLOAD');
  ctx.report.needs_redownload += 1;
  return null;
}

function tableColumns(db: BetterSqlite3.Database, table: string): Set<string> {
  const rows = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
  return new Set(rows.map((r) => r.name));
}

function requireTables(db: BetterSqlite3.Database): void {
  for (const table of ['project', 'character', 'project_character', 'video', 'scene']) {
    if (tableColumns(db, table).size === 0) throw new FlowkitImportError(`Not a Flow Kit database: table '${table}' is missing`);
  }
}

function importMaterial(source: BetterSqlite3.Database, target: Database, id: string, report: ProjectImportReport): string {
  if (findMaterial(target, id)) return id;
  const hasTable = tableColumns(source, 'material').size > 0;
  const row = hasTable ? (source.prepare('SELECT * FROM material WHERE id = ?').get(id) as Row | undefined) : undefined;
  const style = row ? str(row, 'style_instruction') : null;
  if (!row || !style) {
    report.warnings.push(`Material '${id}' not found in the source; project set to 'realistic'`);
    return 'realistic';
  }
  target
    .prepare(
      `INSERT INTO material (id, name, style_instruction, negative_prompt, scene_prefix, lighting, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(id, str(row, 'name') ?? id, style, str(row, 'negative_prompt'), str(row, 'scene_prefix'), str(row, 'lighting') ?? 'Studio lighting, highly detailed', timestamp(str(row, 'created_at'), nowIso()));
  return id;
}

const SLOT_FIELDS = ['image', 'video', 'upscale'] as const;

function importProject(source: BetterSqlite3.Database, target: Database, project: Row, outputDir: string): ProjectImportReport {
  const id = str(project, 'id') ?? '';
  const name = str(project, 'name') ?? id;
  const report: ProjectImportReport = {
    id, name, status: 'imported', entities: 0, entities_linked_existing: 0, videos: 0, scenes: 0,
    local_media: 0, needs_redownload: 0, missing_local_files: 0, warnings: [],
  };
  if (target.prepare('SELECT 1 FROM project WHERE id = ?').get(id)) {
    return { ...report, status: 'skipped', reason: 'a project with this id already exists in the target' };
  }
  const now = nowIso();
  const slug = slugify(name) || 'project';
  const projectOut = join(outputDir, slug);
  const ctx: MediaContext = {
    target,
    report,
    insertMarker: target.prepare(
      `INSERT OR REPLACE INTO media_redownload (owner_type, owner_id, field, media_id, source_url, state) VALUES (?, ?, ?, ?, ?, ?)`,
    ),
  };

  const material = importMaterial(source, target, str(project, 'material') ?? 'realistic', report);
  target
    .prepare(
      `INSERT INTO project (id, name, description, story, thumbnail_url, language, status, user_paygate_tier, narrator_voice,
         narrator_ref_audio, material, allow_music, allow_voice, video_model_family, created_at, updated_at)
       VALUES (?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      id, name, str(project, 'description'), str(project, 'story'),
      str(project, 'language') ?? 'en',
      oneOf(str(project, 'status'), PROJECT_STATUSES, 'ACTIVE'),
      oneOf(str(project, 'user_paygate_tier'), TIERS, 'PAYGATE_TIER_ONE'),
      str(project, 'narrator_voice'),
      str(project, 'narrator_ref_audio'),
      material,
      numOrNull(project, 'allow_music') === 1 ? 1 : 0,
      numOrNull(project, 'allow_voice') === 1 ? 1 : 0,
      oneOf(str(project, 'video_model_family'), FAMILIES, 'veo'),
      timestamp(str(project, 'created_at'), now),
      timestamp(str(project, 'updated_at'), now),
    );
  const thumb = resolveMedia(ctx, 'project', id, 'thumbnail_url', str(project, 'thumbnail_url'), null);
  if (thumb) target.prepare('UPDATE project SET thumbnail_url = ? WHERE id = ?').run(thumb, id);

  // Entities: shared entities keep one row and gain a link.
  const entities = source
    .prepare('SELECT c.* FROM character c JOIN project_character pc ON pc.character_id = c.id WHERE pc.project_id = ? ORDER BY c.created_at, c.rowid')
    .all(id) as Row[];
  const insertEntity = target.prepare(
    `INSERT INTO character (id, name, slug, entity_type, description, image_prompt, voice_description, reference_image_url, media_id, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?)`,
  );
  const link = target.prepare('INSERT OR IGNORE INTO project_character (project_id, character_id) VALUES (?, ?)');
  for (const entity of entities) {
    const entityId = str(entity, 'id') ?? '';
    if (target.prepare('SELECT 1 FROM character WHERE id = ?').get(entityId)) {
      report.entities_linked_existing += 1;
    } else {
      const entityName = str(entity, 'name') ?? entityId;
      const type = str(entity, 'entity_type');
      if (type !== null && !ENTITY_TYPES.has(type)) report.warnings.push(`Entity ${entityName}: unknown type '${type}', imported as character`);
      insertEntity.run(
        entityId, entityName, str(entity, 'slug') ?? slugify(entityName), oneOf(type, ENTITY_TYPES, 'character'),
        str(entity, 'description'), str(entity, 'image_prompt'), str(entity, 'voice_description'),
        str(entity, 'media_id'), timestamp(str(entity, 'created_at'), now), timestamp(str(entity, 'updated_at'), now),
      );
      const ref = resolveMedia(ctx, 'entity', entityId, 'reference_image_url', str(entity, 'reference_image_url'), str(entity, 'media_id'));
      if (ref) target.prepare('UPDATE character SET reference_image_url = ? WHERE id = ?').run(ref, entityId);
      report.entities += 1;
    }
    link.run(id, entityId);
  }

  const videos = source.prepare('SELECT * FROM video WHERE project_id = ? ORDER BY display_order, created_at').all(id) as Row[];
  for (const video of videos) {
    const videoId = str(video, 'id') ?? '';
    target
      .prepare(
        `INSERT INTO video (id, project_id, title, description, display_order, status, duration, target_duration_s, resolution,
           orientation, youtube_id, privacy, tags, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        videoId, id, str(video, 'title') ?? 'Untitled', str(video, 'description'), numOrNull(video, 'display_order') ?? 0,
        oneOf(str(video, 'status'), VIDEO_STATUSES, 'DRAFT'), numOrNull(video, 'duration'), numOrNull(video, 'target_duration_s'),
        str(video, 'resolution'), oneOfOrNull(str(video, 'orientation'), ORIENTATIONS), str(video, 'youtube_id'),
        oneOf(str(video, 'privacy'), PRIVACY, 'unlisted'), str(video, 'tags'),
        timestamp(str(video, 'created_at'), now), timestamp(str(video, 'updated_at'), now),
      );
    for (const field of ['vertical_url', 'horizontal_url', 'thumbnail_url']) {
      const value = resolveMedia(ctx, 'video', videoId, field, str(video, field), null);
      if (value) target.prepare(`UPDATE video SET ${field} = ? WHERE id = ?`).run(value, videoId);
    }
    report.videos += 1;

    const scenes = source.prepare('SELECT * FROM scene WHERE video_id = ? ORDER BY display_order, created_at').all(videoId) as Row[];
    const sceneIds = new Set(scenes.map((s) => str(s, 'id')));
    const parents = new Map<string, string>();
    for (const scene of scenes) {
      const sceneId = str(scene, 'id') ?? '';
      const order = numOrNull(scene, 'display_order') ?? 0;
      let names = str(scene, 'character_names');
      if (names !== null) {
        try {
          const parsed = JSON.parse(names) as unknown;
          names = Array.isArray(parsed) && parsed.every((n) => typeof n === 'string') && parsed.length > 0 ? JSON.stringify(parsed) : null;
        } catch {
          names = null;
        }
      }
      let chain = oneOf(str(scene, 'chain_type'), CHAIN_TYPES, 'ROOT');
      let parent = str(scene, 'parent_scene_id');
      if (parent !== null && !sceneIds.has(parent)) {
        report.warnings.push(`Scene ${order}: parent ${parent} is not in the same video; imported as ROOT`);
        parent = null;
        if (chain === 'CONTINUATION') chain = 'ROOT';
      }
      if (chain === 'CONTINUATION' && parent === null) chain = 'ROOT';
      target
        .prepare(
          `INSERT INTO scene (id, video_id, display_order, prompt, image_prompt, video_prompt, character_names, chain_type, source,
             vertical_image_media_id, vertical_image_status, vertical_video_media_id, vertical_video_status,
             vertical_upscale_media_id, vertical_upscale_status, horizontal_image_media_id, horizontal_image_status,
             horizontal_video_media_id, horizontal_video_status, horizontal_upscale_media_id, horizontal_upscale_status,
             vertical_end_scene_media_id, horizontal_end_scene_media_id, trim_start, trim_end, duration, transition_prompt,
             narrator_text, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          sceneId, videoId, order, str(scene, 'prompt'), str(scene, 'image_prompt'), str(scene, 'video_prompt'), names, chain,
          oneOf(str(scene, 'source'), SOURCES, 'root'),
          ...(['vertical', 'horizontal'] as const).flatMap((o) =>
            SLOT_FIELDS.flatMap((slot) => [str(scene, `${o}_${slot}_media_id`), oneOf(str(scene, `${o}_${slot}_status`), MEDIA_STATUSES, 'PENDING')]),
          ),
          str(scene, 'vertical_end_scene_media_id'), str(scene, 'horizontal_end_scene_media_id'),
          numOrNull(scene, 'trim_start'), numOrNull(scene, 'trim_end'), numOrNull(scene, 'duration'),
          str(scene, 'transition_prompt'), str(scene, 'narrator_text'),
          timestamp(str(scene, 'created_at'), now), timestamp(str(scene, 'updated_at'), now),
        );
      // Parents are set once every scene row of the video exists.
      if (parent !== null) parents.set(sceneId, parent);
      // Flow Kit kept downloaded clips as output/<slug>/4k/scene_NNN_<id>.mp4 (or <id>.mp4).
      const canonical4k = [join(projectOut, '4k', sceneFileName(order, sceneId, 'mp4')), join(projectOut, '4k', `${sceneId}.mp4`)];
      for (const orientation of ['vertical', 'horizontal'] as const) {
        for (const slot of SLOT_FIELDS) {
          const field = `${orientation}_${slot}_url`;
          const fallbacks = slot === 'image' ? [] : canonical4k;
          const value = resolveMedia(ctx, 'scene', sceneId, field, str(scene, field), str(scene, `${orientation}_${slot}_media_id`), fallbacks);
          if (value) target.prepare(`UPDATE scene SET ${field} = ? WHERE id = ?`).run(value, sceneId);
        }
      }
      report.scenes += 1;
    }
    const setParent = target.prepare('UPDATE scene SET parent_scene_id = ? WHERE id = ?');
    for (const [child, parent] of parents) setParent.run(parent, child);
  }
  return report;
}

/** Back up the source, then import the selected projects, each in its own transaction. */
export async function importFlowkit(options: ImportOptions): Promise<ImportReport> {
  const sourcePath = resolve(options.source);
  if (!isFile(sourcePath)) throw new FlowkitImportError(`Flow Kit database not found: ${sourcePath}`);
  if (resolve(options.target.name) === sourcePath) throw new FlowkitImportError('Target database must differ from the source');
  const now = options.now?.() ?? new Date();
  const source = new BetterSqlite3(sourcePath, { readonly: true, fileMustExist: true });
  try {
    source.pragma('query_only = ON');
    const backup = await backupSource(source, options.backupDir ?? backupsDir(), now);
    requireTables(source);
    const outputDir = options.flowkitOutputDir ?? join(resolve(sourcePath, '..'), 'output');

    const all = source.prepare('SELECT * FROM project ORDER BY created_at, rowid').all() as Row[];
    let selected = all;
    if (options.projectIds && options.projectIds.length > 0) {
      const wanted = new Set(options.projectIds);
      selected = all.filter((p) => wanted.has(str(p, 'id') ?? ''));
      const missing = [...wanted].filter((idValue) => !selected.some((p) => str(p, 'id') === idValue));
      if (missing.length > 0) throw new FlowkitImportError(`Project(s) not found in the source: ${missing.join(', ')}`);
    }

    const recordImport = options.target.prepare('INSERT INTO flowkit_import (project_id, source_db, backup_path, summary) VALUES (?, ?, ?, ?)');
    const projects: ProjectImportReport[] = [];
    for (const project of selected) {
      const report = options.target.transaction(() => {
        const result = importProject(source, options.target, project, outputDir);
        if (result.status === 'imported') {
          recordImport.run(result.id, sourcePath, backup, JSON.stringify(result));
        }
        return result;
      })();
      projects.push(report);
    }
    return { source: sourcePath, backup_path: backup, projects };
  } finally {
    source.close();
  }
}
