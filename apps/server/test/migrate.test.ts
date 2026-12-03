import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import BetterSqlite3 from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { openDatabase } from '../src/db/database.js';
import { loadMigrations, migrate } from '../src/db/migrate.js';

const EXPECTED_TABLES = [
  'app_state',
  'character',
  'flowkit_import',
  'material',
  'media_redownload',
  'project',
  'project_character',
  'provider_job',
  'request',
  'scene',
  'schema_migration',
  'video',
];

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('migrations', () => {
  it('create every table and record each version once', () => {
    const db = openDatabase(':memory:');
    const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all() as { name: string }[]).map((r) => r.name);
    expect(tables).toEqual(expect.arrayContaining(EXPECTED_TABLES)); // later phases add tables
    expect(migrate(db)).toEqual([]); // already current
    const versions = db.prepare('SELECT version FROM schema_migration ORDER BY version').all();
    expect(versions).toEqual(loadMigrations().map((m) => ({ version: m.version })));
    expect(db.pragma('foreign_keys', { simple: true })).toBe(1);
    db.close();
  });

  it('keep a file database across reopen', () => {
    const dir = mkdtempSync(join(tmpdir(), 'sw-migrate-'));
    dirs.push(dir);
    const path = join(dir, 'nested', 'test.db');
    openDatabase(path).close();
    const db = openDatabase(path);
    expect(db.pragma('journal_mode', { simple: true })).toBe('wal');
    db.close();
  });

  it('provider_job has a driver column defaulting to agent and rejecting unknown drivers', () => {
    const db = openDatabase(':memory:');
    db.prepare("INSERT INTO provider_job (id, provider, kind) VALUES ('j1', 'flow', 'image')").run();
    expect(db.prepare("SELECT driver FROM provider_job WHERE id = 'j1'").get()).toEqual({ driver: 'agent' });
    expect(() => db.prepare("INSERT INTO provider_job (id, provider, kind, driver) VALUES ('j2', 'flow', 'image', 'rpc')").run()).toThrow(/CHECK/);
    db.close();
  });

  it('drop the stale refused extension id left by the old pairing hint, and nothing else', () => {
    const db = new BetterSqlite3(':memory:');
    const all = loadMigrations();
    const cleanup = all.find((m) => m.name === '005-drop-stale-extension-refused-id.sql');
    expect(cleanup).toBeDefined();
    migrate(db, all.filter((m) => m.version < cleanup!.version));
    const put = db.prepare('INSERT INTO app_state (key, value) VALUES (?, ?)');
    put.run('extension.refused_id', 'abcdefghijklmnopabcdefghijklmnop');
    put.run('extension.pinned_id', 'ponmlkjihgfedcbaponmlkjihgfedcba');
    expect(migrate(db, all)).toContain(cleanup!.version);
    expect(db.prepare('SELECT key FROM app_state ORDER BY key').all()).toEqual([{ key: 'extension.pinned_id' }]);
    db.close();
  });

  it('reject gaps in numbering', () => {
    const dir = mkdtempSync(join(tmpdir(), 'sw-migrations-'));
    dirs.push(dir);
    writeFileSync(join(dir, '001-a.sql'), 'CREATE TABLE a (id INTEGER);');
    writeFileSync(join(dir, '003-c.sql'), 'CREATE TABLE c (id INTEGER);');
    expect(() => loadMigrations(dir)).toThrow(/without gaps/);
  });

  it('roll back a failing migration as a whole', () => {
    const db = new BetterSqlite3(':memory:');
    const broken = [{ version: 1, name: '001-broken.sql', sql: 'CREATE TABLE ok (id INTEGER); CREATE TABLE ok (id INTEGER);' }];
    expect(() => migrate(db, broken)).toThrow();
    expect(db.prepare("SELECT name FROM sqlite_master WHERE name = 'ok'").get()).toBeUndefined();
    db.close();
  });
});
