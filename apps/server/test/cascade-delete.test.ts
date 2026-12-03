import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openDatabase, type Database } from '../src/db/database.js';
import { getEntity, insertEntity, linkEntity } from '../src/repositories/entity-repository.js';
import { deleteProject, insertProject } from '../src/repositories/project-repository.js';
import { insertScene } from '../src/repositories/scene-repository.js';
import { insertVideo, deleteVideo } from '../src/repositories/video-repository.js';
import { removeScene } from '../src/services/scenes.js';
import { getScene } from '../src/repositories/scene-repository.js';

const count = (db: Database, table: string): number =>
  (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;

function newProject(db: Database, name: string) {
  return insertProject(db, {
    name,
    language: 'en',
    user_paygate_tier: 'PAYGATE_TIER_ONE',
    material: 'realistic',
    allow_music: false,
    allow_voice: false,
    video_model_family: 'veo',
  });
}

function newEntity(db: Database, name: string) {
  return insertEntity(db, { name, slug: name.toLowerCase(), entity_type: 'character', description: name, image_prompt: name });
}

describe('cascade delete', () => {
  let db: Database;
  beforeEach(() => {
    db = openDatabase(':memory:');
  });
  afterEach(() => db.close());

  it('deleting a project removes its videos, scenes, links, requests and orphaned entities', () => {
    const project = newProject(db, 'Doomed');
    const other = newProject(db, 'Survivor');
    const own = newEntity(db, 'Own');
    const shared = newEntity(db, 'Shared');
    linkEntity(db, project.id, own.id);
    linkEntity(db, project.id, shared.id);
    linkEntity(db, other.id, shared.id);

    const video = insertVideo(db, { project_id: project.id, title: 'Ep 1', display_order: 0 });
    const root = insertScene(db, { video_id: video.id, display_order: 0, prompt: 'a', chain_type: 'ROOT', source: 'root' });
    insertScene(db, { video_id: video.id, display_order: 1, prompt: 'b', chain_type: 'CONTINUATION', parent_scene_id: root.id, source: 'root' });
    db.prepare("INSERT INTO request (id, project_id, video_id, scene_id, type) VALUES ('r1', ?, ?, ?, 'GENERATE_IMAGE')").run(project.id, video.id, root.id);
    const otherVideo = insertVideo(db, { project_id: other.id, title: 'Keep', display_order: 0 });

    expect(deleteProject(db, project.id)).toBe(true);

    expect(count(db, 'video')).toBe(1);
    expect(db.prepare('SELECT id FROM video').get()).toEqual({ id: otherVideo.id });
    expect(count(db, 'scene')).toBe(0);
    expect(count(db, 'request')).toBe(0);
    expect(db.prepare('SELECT project_id, character_id FROM project_character').all()).toEqual([
      { project_id: other.id, character_id: shared.id },
    ]);
    expect(getEntity(db, own.id)).toBeUndefined();
    expect(getEntity(db, shared.id)).toBeDefined();
  });

  it('deleting an unknown project changes nothing', () => {
    newProject(db, 'Keep');
    expect(deleteProject(db, 'missing')).toBe(false);
    expect(count(db, 'project')).toBe(1);
  });

  it('deleting a video removes only its scenes', () => {
    const project = newProject(db, 'P');
    const a = insertVideo(db, { project_id: project.id, title: 'A', display_order: 0 });
    const b = insertVideo(db, { project_id: project.id, title: 'B', display_order: 1 });
    insertScene(db, { video_id: a.id, display_order: 0, prompt: 'a', chain_type: 'ROOT', source: 'root' });
    const kept = insertScene(db, { video_id: b.id, display_order: 0, prompt: 'b', chain_type: 'ROOT', source: 'root' });
    expect(deleteVideo(db, a.id)).toBe(true);
    expect(db.prepare('SELECT id FROM scene').all()).toEqual([{ id: kept.id }]);
  });

  it('deleting a parent scene turns its CONTINUATION children into ROOT scenes', () => {
    const project = newProject(db, 'P');
    const video = insertVideo(db, { project_id: project.id, title: 'A', display_order: 0 });
    const root = insertScene(db, { video_id: video.id, display_order: 0, prompt: 'a', chain_type: 'ROOT', source: 'root' });
    const child = insertScene(db, { video_id: video.id, display_order: 1, prompt: 'b', chain_type: 'CONTINUATION', parent_scene_id: root.id, source: 'root' });
    expect(removeScene(db, root.id)).toBe(true);
    expect(getScene(db, child.id)).toMatchObject({ chain_type: 'ROOT', parent_scene_id: null });
  });
});
