/**
 * `scenewright pair-extension [<id>]`: optionally pin the server to one Chrome
 * extension. Without a pin (or SCENEWRIGHT_EXTENSION_ID) any extension pairs
 * itself on connect, one at a time; a pin refuses every other extension.
 */
import type { Database } from 'better-sqlite3';
import { isExtensionId, pinExtension, pinnedExtensionId } from './repositories/extension-pin-repository.js';

export interface PairExtensionDeps {
  db: Database;
  env: Record<string, string | undefined>;
  out: (line: string) => void;
  err: (line: string) => void;
}

const USAGE = [
  'Usage: scenewright pair-extension [<extension id>]',
  '  Find the id on chrome://extensions (turn on Developer mode) under "Scenewright".',
  '  Optional: without a pin, the Scenewright extension pairs itself when it connects.',
  '  No restart needed: the server reads the pin on the next connection.',
].join('\n');

export function runPairExtension(args: readonly string[], deps: PairExtensionDeps): number {
  const [id, ...extra] = args;
  if (extra.length > 0) {
    deps.err(USAGE);
    return 2;
  }
  if (id === undefined) {
    const pinned = pinnedExtensionId(deps.db, deps.env);
    if (pinned) {
      deps.out(`Paired extension: ${pinned}${deps.env.SCENEWRIGHT_EXTENSION_ID ? ' (from SCENEWRIGHT_EXTENSION_ID)' : ''}`);
      return 0;
    }
    deps.out('Paired extension: none (any extension pairs itself on connect, one at a time)');
    deps.out(USAGE);
    return 0;
  }
  if (!isExtensionId(id)) {
    deps.err(`Not a Chrome extension id (32 letters a-p): ${id}\n${USAGE}`);
    return 2;
  }
  pinExtension(deps.db, id);
  deps.out(`Pinned the Scenewright extension ${id}. Other extensions are refused.`);
  if (deps.env.SCENEWRIGHT_EXTENSION_ID && deps.env.SCENEWRIGHT_EXTENSION_ID !== id) {
    deps.out(`Note: SCENEWRIGHT_EXTENSION_ID=${deps.env.SCENEWRIGHT_EXTENSION_ID} is set and takes precedence over this pairing.`);
  }
  return 0;
}
