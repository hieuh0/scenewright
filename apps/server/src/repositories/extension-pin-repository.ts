import type { Database } from 'better-sqlite3';
import { getState, setState } from './app-state-repository.js';

const PINNED_KEY = 'extension.pinned_id';
const SEEN_KEY = 'extension.unpaired_seen_ids';
const MAX_SEEN = 5;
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

/** Persist the pairing the user confirmed. The unverified ids seen before it are forgotten. */
export function pinExtension(db: Database, id: string): void {
  if (!isExtensionId(id)) throw new RangeError(`Not a Chrome extension id (32 letters a-p): ${id}`);
  setState(db, PINNED_KEY, id);
  setState(db, SEEN_KEY, '[]');
}

/**
 * Remember an extension that tried to connect while none is paired, so
 * `scenewright pair-extension` can list it. Any installed extension can
 * appear here, so the list is unverified; once an extension is paired,
 * nothing is recorded (a hostile extension probing the socket must never
 * become a suggestion).
 */
export function recordUnpairedExtension(db: Database, id: string): void {
  if (!isExtensionId(id) || pinnedExtensionId(db)) return;
  const seen = [id, ...unpairedExtensionIds(db).filter((other) => other !== id)].slice(0, MAX_SEEN);
  setState(db, SEEN_KEY, JSON.stringify(seen));
}

/** Extension ids seen while none was paired, most recent first. Unverified. */
export function unpairedExtensionIds(db: Database): string[] {
  const raw = getState(db, SEEN_KEY);
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === 'string' && isExtensionId(id)) : [];
  } catch {
    return [];
  }
}

export type ExtensionCheck = { ok: true; id: string } | { ok: false; id: string | null; reason: string };

/** Is `origin` the paired Scenewright extension? */
export function checkExtensionOrigin(db: Database, origin: string | undefined): ExtensionCheck {
  const id = extensionIdOf(origin);
  if (!id) return { ok: false, id: null, reason: 'Only the Scenewright extension may connect' };
  const pinned = pinnedExtensionId(db);
  if (!pinned) {
    return { ok: false, id, reason: 'No extension is paired yet: run scenewright pair-extension <id> with the id chrome://extensions shows for Scenewright' };
  }
  if (pinned !== id) return { ok: false, id, reason: 'This extension is not the paired Scenewright extension' };
  return { ok: true, id };
}

/** What the server thinks of an extension id: lets the extension tell "not paired" from "server down". */
export interface PairingStatus {
  paired: boolean;
  trusted: boolean;
}

export function pairingStatus(db: Database, id: string): PairingStatus {
  const pinned = pinnedExtensionId(db);
  return { paired: pinned !== null, trusted: pinned === id };
}
