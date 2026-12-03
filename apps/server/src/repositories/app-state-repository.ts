import type { Database } from 'better-sqlite3';
import { nowIso } from '../db/database.js';

export function getState(db: Database, key: string): string | undefined {
  const row = db.prepare('SELECT value FROM app_state WHERE key = ?').get(key) as { value: string } | undefined;
  return row?.value;
}

export function setState(db: Database, key: string, value: string): void {
  db.prepare(
    `INSERT INTO app_state (key, value, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
  ).run(key, value, nowIso());
}

export function deleteState(db: Database, key: string): void {
  db.prepare('DELETE FROM app_state WHERE key = ?').run(key);
}
