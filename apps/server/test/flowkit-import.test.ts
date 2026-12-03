import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import BetterSqlite3 from 'better-sqlite3';
import { afterAll, describe, expect, it } from 'vitest';
import { openDatabase } from '../src/db/database.js';
import { importFlowkit } from '../src/import/flowkit-import.js';
import { cleanupTempDirs, tempDir } from './media-helpers.js';

afterAll(cleanupTempDirs);

/** The parts of Flow Kit's agent/db/schema.py the importer reads, with its timestamp format. */
const FLOWKIT_SCHEMA = `
CREATE TABLE character (id TEXT PRIMARY KEY, name TEXT NOT NULL, slug TEXT, entity_type TEXT NOT NULL DEFAULT 'character',
  description TEXT, image_prompt TEXT, voice_description TEXT, reference_image_url TEXT, media_id TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')), updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')));
CREATE TABLE project (id TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT, story TEXT, thumbnail_url TEXT, language TEXT NOT NULL DEFAULT 'en',
  status TEXT NOT NULL DEFAULT 'ACTIVE', user_paygate_tier TEXT NOT NULL DEFAULT 'PAYGATE_TIER_ONE', narrator_voice TEXT, narrator_ref_audio TEXT,
  material TEXT DEFAULT 'realistic', allow_music INTEGER NOT NULL DEFAULT 0, allow_voice INTEGER NOT NULL DEFAULT 0, video_model_family TEXT NOT NULL DEFAULT 'veo',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')), updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')));
CREATE TABLE material (id TEXT PRIMARY KEY, name TEXT NOT NULL, style_instruction TEXT NOT NULL, negative_prompt TEXT, scene_prefix TEXT,
  lighting TEXT DEFAULT 'Studio lighting, highly detailed', created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')));
CREATE TABLE project_character (project_id TEXT NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  character_id TEXT NOT NULL REFERENCES character(id) ON DELETE CASCADE, PRIMARY KEY (project_id, character_id));
CREATE TABLE video (id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES project(id) ON DELETE CASCADE, title TEXT NOT NULL, description TEXT,
  display_order INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'DRAFT', vertical_url TEXT, horizontal_url TEXT, thumbnail_url TEXT,
  duration REAL, target_duration_s REAL, resolution TEXT, orientation TEXT, youtube_id TEXT, privacy TEXT NOT NULL DEFAULT 'unlisted', tags TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')), updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')));
CREATE TABLE scene (id TEXT PRIMARY KEY, video_id TEXT NOT NULL REFERENCES video(id) ON DELETE CASCADE, display_order INTEGER NOT NULL DEFAULT 0,
  prompt TEXT, image_prompt TEXT, video_prompt TEXT, character_names TEXT, parent_scene_id TEXT REFERENCES scene(id) ON DELETE SET NULL,
  chain_type TEXT NOT NULL DEFAULT 'ROOT', source TEXT NOT NULL DEFAULT 'root',
  vertical_image_url TEXT, vertical_image_media_id TEXT, vertical_image_status TEXT NOT NULL DEFAULT 'PENDING',
  vertical_video_url TEXT, vertical_video_media_id TEXT, vertical_video_status TEXT NOT NULL DEFAULT 'PENDING',
  vertical_upscale_url TEXT, vertical_upscale_media_id TEXT, vertical_upscale_status TEXT NOT NULL DEFAULT 'PENDING',
  horizontal_image_url TEXT, horizontal_image_media_id TEXT, horizontal_image_status TEXT NOT NULL DEFAULT 'PENDING',
  horizontal_video_url TEXT, horizontal_video_media_id TEXT, horizontal_video_status TEXT NOT NULL DEFAULT 'PENDING',
  horizontal_upscale_url TEXT, horizontal_upscale_media_id TEXT, horizontal_upscale_status TEXT NOT NULL DEFAULT 'PENDING',
  vertical_end_scene_media_id TEXT, horizontal_end_scene_media_id TEXT, trim_start REAL, trim_end REAL, duration REAL,
  transition_prompt TEXT, narrator_text TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')), updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')));
CREATE TABLE request (id TEXT PRIMARY KEY, project_id TEXT, scene_id TEXT, type TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'PENDING');
CREATE TABLE provider_job (id TEXT PRIMARY KEY, provider TEXT NOT NULL, kind TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'QUEUED');
`;

const SIGNED = 'https://storage.googleapis.com/flow-media/abc.mp4?Expires=1764000000&Signature=xyz';

interface Fixture {
  dir: string;
  db: string;
  localImage: string;
  local4k: string;
}

async function buildFixture(): Promise<Fixture> {
  const dir = tempDir('sw-fk-');
  const dbPath = join(dir, 'flow_agent.db');
  const localImage = join(dir, 'refs', 'mira.png');
  await mkdir(join(dir, 'refs'), { recursive: true });
  writeFileSync(localImage, 'png');
  // Flow Kit's downloaded 4K copy for scene s0, under output/<project slug>/4k/.
  const local4k = join(dir, 'output', 'pip_the_lighthouse_fox', '4k', 'scene_000_s0.mp4');
  await mkdir(join(dir, 'output', 'pip_the_lighthouse_fox', '4k'), { recursive: true });
  writeFileSync(local4k, 'mp4');

  const db = new BetterSqlite3(dbPath);
  db.pragma('journal_mode = WAL');
  db.exec(FLOWKIT_SCHEMA);
  db.prepare("INSERT INTO material (id, name, style_instruction, negative_prompt) VALUES ('watercolor_ink', 'Watercolor Ink', 'soft watercolor washes', 'photo')").run();
  db.prepare(
    `INSERT INTO project (id, name, story, material, narrator_voice, allow_music, created_at, updated_at)
     VALUES ('p1', 'Pip the Lighthouse Fox', 'A fox keeps the light.', 'watercolor_ink', 'warm male narrator', 1, '2026-12-01T10:00:00Z', '2026-12-01T10:05:00Z')`,
  ).run();
  db.prepare("INSERT INTO project (id, name, material, user_paygate_tier) VALUES ('p2', 'Second', 'anime', 'BOGUS_TIER')").run();
  const entity = db.prepare('INSERT INTO character (id, name, slug, entity_type, reference_image_url, media_id) VALUES (?, ?, ?, ?, ?, ?)');
  entity.run('e1', 'Pip', 'pip', 'character', SIGNED, 'media-e1');
  entity.run('e2', 'Captain Mira', null, 'character', pathToFileURL(localImage).href, 'media-e2');
  entity.run('e3', 'Old Lighthouse', 'old_lighthouse', 'location', join(dir, 'gone.png'), null);
  entity.run('e4', 'Brass Lantern', 'brass_lantern', 'visual_asset', null, null);
  const link = db.prepare('INSERT INTO project_character VALUES (?, ?)');
  for (const id of ['e1', 'e2', 'e3', 'e4']) link.run('p1', id);
  link.run('p2', 'e4');
  db.prepare("INSERT INTO video (id, project_id, title, orientation, status) VALUES ('v1', 'p1', 'Pip and the Lighthouse', 'VERTICAL', 'PROCESSING')").run();
  db.prepare("INSERT INTO video (id, project_id, title) VALUES ('v2', 'p1', 'Other')").run();
  db.prepare("INSERT INTO scene (id, video_id, display_order, prompt) VALUES ('x0', 'v2', 0, 'other video')").run();
  const scene = db.prepare(
    `INSERT INTO scene (id, video_id, display_order, prompt, character_names, chain_type, parent_scene_id, vertical_image_url, vertical_image_media_id,
       vertical_image_status, vertical_video_url, vertical_video_media_id, vertical_video_status, narrator_text)
     VALUES (?, 'v1', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  scene.run('s0', 0, 'Pip watches the storm', '["pip","old_lighthouse"]', 'ROOT', null, SIGNED, 'img-s0', 'COMPLETED', SIGNED, 'vid-s0', 'COMPLETED', 'The storm rolls in.');
  scene.run('s1', 1, 'Pip climbs', 'not json', 'CONTINUATION', 's0', pathToFileURL(localImage).href, 'img-s1', 'COMPLETED', null, null, 'PENDING', null);
  scene.run('s2', 2, 'Orphan', null, 'CONTINUATION', 'x0', null, null, 'PENDING', null, null, 'PENDING', null);
  db.prepare("INSERT INTO request (id, project_id, scene_id, type, status) VALUES ('r1', 'p1', 's0', 'GENERATE_IMAGE', 'FAILED')").run();
  db.close();
  return { dir, db: dbPath, localImage, local4k };
}

const sha = (path: string): string => createHash('sha256').update(readFileSync(path)).digest('hex');

describe('Flow Kit import', () => {
  it('backs up the source, imports one project and leaves the source untouched', async () => {
    const fx = await buildFixture();
    const before = { db: sha(fx.db), wal: existsSync(`${fx.db}-wal`) ? sha(`${fx.db}-wal`) : null };
    const target = openDatabase(':memory:');
    const backupDir = join(fx.dir, 'backups');

    const report = await importFlowkit({ source: fx.db, target, backupDir, projectIds: ['p1'], now: () => new Date('2026-12-03T23:49:00Z') });

    // Backup first, under a timestamped name, and it is a sound SQLite copy.
    expect(report.backup_path).toBe(join(backupDir, 'flow_agent-20261203-234900Z.db'));
    const backup = new BetterSqlite3(report.backup_path, { readonly: true });
    expect(backup.pragma('quick_check', { simple: true })).toBe('ok');
    expect(backup.prepare('SELECT COUNT(*) AS n FROM project').get()).toEqual({ n: 2 });
    backup.close();
    expect(sha(fx.db)).toBe(before.db);
    if (before.wal !== null) expect(sha(`${fx.db}-wal`)).toBe(before.wal);

    expect(report.projects).toHaveLength(1);
    const p = report.projects[0];
    expect(p).toMatchObject({ id: 'p1', status: 'imported', entities: 4, videos: 2, scenes: 4, needs_redownload: 2, missing_local_files: 1 });
    // e2 reference + s1 image (file:// URLs) + s0 video from the 4K copy.
    expect(p?.local_media).toBe(3);
    expect(p?.warnings).toEqual(['Scene 2: parent x0 is not in the same video; imported as ROOT']);

    const project = target.prepare('SELECT * FROM project WHERE id = ?').get('p1') as Record<string, unknown>;
    expect(project).toMatchObject({ name: 'Pip the Lighthouse Fox', material: 'watercolor_ink', narrator_voice: 'warm male narrator', allow_music: 1, created_at: '2026-12-01T10:00:00.000Z' });
    expect(target.prepare("SELECT style_instruction FROM material WHERE id = 'watercolor_ink'").get()).toEqual({ style_instruction: 'soft watercolor washes' });

    const entities = target.prepare('SELECT id, slug, entity_type, reference_image_url, media_id FROM character ORDER BY id').all();
    expect(entities).toEqual([
      { id: 'e1', slug: 'pip', entity_type: 'character', reference_image_url: null, media_id: 'media-e1' },
      { id: 'e2', slug: 'captain_mira', entity_type: 'character', reference_image_url: fx.localImage, media_id: 'media-e2' },
      { id: 'e3', slug: 'old_lighthouse', entity_type: 'location', reference_image_url: null, media_id: null },
      { id: 'e4', slug: 'brass_lantern', entity_type: 'visual_asset', reference_image_url: null, media_id: null },
    ]);

    const scenes = target.prepare("SELECT id, chain_type, parent_scene_id, character_names, vertical_image_url, vertical_video_url, vertical_video_status, vertical_image_media_id FROM scene WHERE video_id = 'v1' ORDER BY display_order").all();
    expect(scenes).toEqual([
      { id: 's0', chain_type: 'ROOT', parent_scene_id: null, character_names: '["pip","old_lighthouse"]', vertical_image_url: null, vertical_video_url: fx.local4k, vertical_video_status: 'COMPLETED', vertical_image_media_id: 'img-s0' },
      { id: 's1', chain_type: 'CONTINUATION', parent_scene_id: 's0', character_names: null, vertical_image_url: fx.localImage, vertical_video_url: null, vertical_video_status: 'PENDING', vertical_image_media_id: 'img-s1' },
      { id: 's2', chain_type: 'ROOT', parent_scene_id: null, character_names: null, vertical_image_url: null, vertical_video_url: null, vertical_video_status: 'PENDING', vertical_image_media_id: null },
    ]);

    const markers = target.prepare('SELECT owner_type, owner_id, field, media_id, state FROM media_redownload ORDER BY owner_type, owner_id, field').all();
    expect(markers).toEqual([
      { owner_type: 'entity', owner_id: 'e1', field: 'reference_image_url', media_id: 'media-e1', state: 'NEEDS_REDOWNLOAD' },
      { owner_type: 'entity', owner_id: 'e3', field: 'reference_image_url', media_id: null, state: 'MISSING_LOCAL_FILE' },
      { owner_type: 'scene', owner_id: 's0', field: 'vertical_image_url', media_id: 'img-s0', state: 'NEEDS_REDOWNLOAD' },
    ]);
    // Runtime state from Flow Kit is not carried over.
    expect(target.prepare('SELECT COUNT(*) AS n FROM request').get()).toEqual({ n: 0 });
    expect(target.prepare('SELECT COUNT(*) AS n FROM flowkit_import').get()).toEqual({ n: 1 });
    target.close();
  });

  it('imports everything, links shared entities once and skips projects already imported', async () => {
    const fx = await buildFixture();
    const target = openDatabase(':memory:');
    const backupDir = join(fx.dir, 'backups');
    const first = await importFlowkit({ source: fx.db, target, backupDir });
    expect(first.projects.map((p) => [p.id, p.status])).toEqual([['p1', 'imported'], ['p2', 'imported']]);
    // p2 shares e4 with p1: linked, not duplicated. Its bad tier falls back to the default.
    expect(first.projects[1]).toMatchObject({ entities: 0, entities_linked_existing: 1 });
    expect(target.prepare("SELECT user_paygate_tier FROM project WHERE id = 'p2'").get()).toEqual({ user_paygate_tier: 'PAYGATE_TIER_ONE' });
    expect(target.prepare("SELECT COUNT(*) AS n FROM project_character WHERE character_id = 'e4'").get()).toEqual({ n: 2 });

    const second = await importFlowkit({ source: fx.db, target, backupDir, now: () => new Date(Date.now() + 1000) });
    expect(second.projects.every((p) => p.status === 'skipped')).toBe(true);
    expect(readdirSync(backupDir)).toHaveLength(2);
    // Deleting the project cascades to its scenes, whose markers go with them.
    expect(target.prepare("SELECT COUNT(*) AS n FROM media_redownload WHERE owner_type = 'scene'").get()).toEqual({ n: 1 });
    target.prepare("DELETE FROM project WHERE id = 'p1'").run();
    expect(target.prepare("SELECT COUNT(*) AS n FROM media_redownload WHERE owner_type = 'scene'").get()).toEqual({ n: 0 });
    target.close();
  });

  it('refuses unknown project ids, missing files and databases that are not Flow Kit', async () => {
    const fx = await buildFixture();
    const target = openDatabase(':memory:');
    const backupDir = join(fx.dir, 'backups');
    await expect(importFlowkit({ source: fx.db, target, backupDir, projectIds: ['nope'] })).rejects.toThrow(/not found in the source: nope/);
    await expect(importFlowkit({ source: join(fx.dir, 'missing.db'), target, backupDir })).rejects.toThrow(/not found/);
    const other = join(fx.dir, 'other.db');
    const plain = new BetterSqlite3(other);
    plain.exec('CREATE TABLE t (x INTEGER)');
    plain.close();
    await expect(importFlowkit({ source: other, target, backupDir })).rejects.toThrow(/Not a Flow Kit database/);
    target.close();
  });
});
