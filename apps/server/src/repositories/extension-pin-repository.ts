import type { Database } from 'better-sqlite3';
import { getState, setState } from './app-state-repository.js';

const PINNED_KEY = 'extension.pinned_id';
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
 * The one extension the server is pinned to: `SCENEWRIGHT_EXTENSION_ID` when
 * set, else the id the user paired with `scenewright pair-extension <id>`.
 * Null when neither exists; then any extension may connect (pairs itself),
 * one at a time.
 */
export function pinnedExtensionId(db: Database, env: Record<string, string | undefined> = process.env): string | null {
  const fromEnv = env.SCENEWRIGHT_EXTENSION_ID?.trim();
  if (fromEnv) return fromEnv;
  return getState(db, PINNED_KEY) ?? null;
}

/** Pin the server to one extension; every other extension is then refused. */
export function pinExtension(db: Database, id: string): void {
  if (!isExtensionId(id)) throw new RangeError(`Not a Chrome extension id (32 letters a-p): ${id}`);
  setState(db, PINNED_KEY, id);
}

export type ExtensionCheck = { ok: true; id: string } | { ok: false; id: string | null; reason: string };

/**
 * Is `origin` an extension the server accepts? With a pinned id, only that
 * extension. Without one, any extension pairs itself: the queue then takes one
 * extension at a time and reports a second one as a conflict.
 */
export function checkExtensionOrigin(db: Database, origin: string | undefined): ExtensionCheck {
  const id = extensionIdOf(origin);
  if (!id) return { ok: false, id: null, reason: 'Only the Scenewright extension may connect' };
  const pinned = pinnedExtensionId(db);
  if (pinned && pinned !== id) return { ok: false, id, reason: 'This extension is not the paired Scenewright extension' };
  return { ok: true, id };
}

/** Refusal reason for a second extension while another one holds the queue. */
export function conflictReason(connectedId: string): string {
  return `Another Scenewright extension (${connectedId}) is already connected: turn one of them off in chrome://extensions`;
}

/**
 * What the server thinks of an extension id: lets the extension tell "not
 * paired" and "another extension holds the queue" apart from "server down".
 */
export interface PairingStatus {
  paired: boolean;
  trusted: boolean;
  /** Another extension is connected now, so this one is refused until it leaves. */
  connected_elsewhere: boolean;
}

export function pairingStatus(db: Database, id: string, connectedId: string | null): PairingStatus {
  const pinned = pinnedExtensionId(db);
  return {
    paired: true,
    trusted: pinned === null || pinned === id,
    connected_elsewhere: connectedId !== null && connectedId !== id,
  };
}
