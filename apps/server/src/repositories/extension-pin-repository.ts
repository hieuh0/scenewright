import type { Database } from 'better-sqlite3';
import { getState, setState } from './app-state-repository.js';

const PINNED_KEY = 'extension.pinned_id';
const REFUSED_KEY = 'extension.refused_id';
const EXTENSION_ID = /^[a-p]{32}$/;
const EXTENSION_ORIGIN = /^chrome-extension:\/\/([a-p]{32})$/;

export function isExtensionId(value: string): boolean {
  return EXTENSION_ID.test(value);
}

/** The extension id in a `chrome-extension://<id>` origin, or null for any other origin. */
export function extensionIdOf(origin: string | undefined): string | null {
  return origin ? (EXTENSION_ORIGIN.exec(origin)?.[1] ?? null) : null;
}

/**
 * The one extension the server trusts: `SCENEWRIGHT_EXTENSION_ID` when set,
 * else the id the user paired with `scenewright pair-extension <id>`. Null
 * when neither exists; then no extension is trusted at all.
 */
export function pinnedExtensionId(db: Database, env: Record<string, string | undefined> = process.env): string | null {
  const fromEnv = env.SCENEWRIGHT_EXTENSION_ID?.trim();
  if (fromEnv) return fromEnv;
  return getState(db, PINNED_KEY) ?? null;
}

/** Persist the pairing the user confirmed. */
export function pinExtension(db: Database, id: string): void {
  if (!isExtensionId(id)) throw new RangeError(`Not a Chrome extension id (32 letters a-p): ${id}`);
  setState(db, PINNED_KEY, id);
}

/** Remember the last refused extension id, so `scenewright pair-extension` can show it as a hint. */
export function recordRefusedExtension(db: Database, id: string): void {
  setState(db, REFUSED_KEY, id);
}

export function refusedExtensionId(db: Database): string | null {
  return getState(db, REFUSED_KEY) ?? null;
}

export type ExtensionCheck = { ok: true; id: string } | { ok: false; id: string | null; reason: string };

/** Is `origin` the paired Scenewright extension? */
export function checkExtensionOrigin(db: Database, origin: string | undefined): ExtensionCheck {
  const id = extensionIdOf(origin);
  if (!id) return { ok: false, id: null, reason: 'Only the Scenewright extension may connect' };
  const pinned = pinnedExtensionId(db);
  if (!pinned) {
    return { ok: false, id, reason: `No extension is paired yet; if ${id} is Scenewright's id in chrome://extensions, run: scenewright pair-extension ${id}` };
  }
  if (pinned !== id) return { ok: false, id, reason: 'This extension is not the paired Scenewright extension' };
  return { ok: true, id };
}
