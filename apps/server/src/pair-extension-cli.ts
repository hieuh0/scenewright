/**
 * `scenewright pair-extension [<id>]`: the user confirms which Chrome
 * extension the server trusts. Until an extension is paired (or
 * SCENEWRIGHT_EXTENSION_ID is set), the server refuses every extension
 * socket, so another installed extension can never take over the queue.
 */
import type { Database } from 'better-sqlite3';
import { isExtensionId, pinExtension, pinnedExtensionId, refusedExtensionId } from './repositories/extension-pin-repository.js';

export interface PairExtensionDeps {
  db: Database;
  env: Record<string, string | undefined>;
  out: (line: string) => void;
  err: (line: string) => void;
}

const USAGE = [
  'Usage: scenewright pair-extension [<extension id>]',
  '  Find the id on chrome://extensions (turn on Developer mode) under "Scenewright".',
  '  No restart needed: the server reads the pairing on the next connection.',
].join('\n');

export function runPairExtension(args: readonly string[], deps: PairExtensionDeps): number {
  const [id, ...extra] = args;
  if (extra.length > 0) {
    deps.err(USAGE);
    return 2;
  }
  if (id === undefined) {
    const pinned = pinnedExtensionId(deps.db, deps.env);
    const refused = refusedExtensionId(deps.db);
    deps.out(`Paired extension: ${pinned ?? 'none'}${deps.env.SCENEWRIGHT_EXTENSION_ID ? ' (from SCENEWRIGHT_EXTENSION_ID)' : ''}`);
    if (refused && refused !== pinned) {
      deps.out(`Last refused extension: ${refused}. If chrome://extensions shows this id for Scenewright, run: scenewright pair-extension ${refused}`);
    }
    return 0;
  }
  if (!isExtensionId(id)) {
    deps.err(`Not a Chrome extension id (32 letters a-p): ${id}\n${USAGE}`);
    return 2;
  }
  pinExtension(deps.db, id);
  deps.out(`Paired the Scenewright extension ${id}. Other extensions are refused.`);
  if (deps.env.SCENEWRIGHT_EXTENSION_ID && deps.env.SCENEWRIGHT_EXTENSION_ID !== id) {
    deps.out(`Note: SCENEWRIGHT_EXTENSION_ID=${deps.env.SCENEWRIGHT_EXTENSION_ID} is set and takes precedence over this pairing.`);
  }
  return 0;
}
