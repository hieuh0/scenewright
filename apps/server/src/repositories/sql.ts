import type { Database } from 'better-sqlite3';
import { nowIso } from '../db/database.js';

export type SqlValue = string | number | bigint | Buffer | null;

const IDENTIFIER = /^[a-z_]+$/;

/** Convert API values to SQLite values (booleans become 0/1). */
export function toSql(value: unknown): SqlValue {
  if (typeof value === 'boolean') return value ? 1 : 0;
  if (value === undefined || value === null) return null;
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'bigint') return value;
  if (Buffer.isBuffer(value)) return value;
  return JSON.stringify(value);
}

/**
 * Apply a partial update to one row by id and bump `updated_at`.
 * Keys come from validated schemas; they are still checked as identifiers.
 * Returns false when no row has that id.
 */
export function updateRow(db: Database, table: string, id: string, patch: Record<string, unknown>): boolean {
  const entries = Object.entries(patch).filter(([, value]) => value !== undefined);
  for (const name of [table, ...entries.map(([key]) => key)]) {
    if (!IDENTIFIER.test(name)) throw new Error(`Invalid SQL identifier: ${name}`);
  }
  const assignments = [...entries.map(([key]) => `${key} = @${key}`), 'updated_at = @updated_at__'];
  const params: Record<string, SqlValue> = { id__: id, updated_at__: nowIso() };
  for (const [key, value] of entries) params[key] = toSql(value);
  const result = db.prepare(`UPDATE ${table} SET ${assignments.join(', ')} WHERE id = @id__`).run(params);
  return result.changes > 0;
}

/** Parse a JSON column, returning null for empty or malformed content. */
export function parseJsonColumn<T>(raw: unknown, guard: (value: unknown) => value is T): T | null {
  if (typeof raw !== 'string' || raw === '') return null;
  try {
    const value: unknown = JSON.parse(raw);
    return guard(value) ? value : null;
  } catch {
    return null;
  }
}
