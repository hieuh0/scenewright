import { readFileSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/** The extension's build id file, written by its build next to the bundles Chrome loads. */
export function extensionBuildFile(): string {
  return process.env.SCENEWRIGHT_EXTENSION_DIST
    ? `${process.env.SCENEWRIGHT_EXTENSION_DIST}/build-id.txt`
    : fileURLToPath(new URL('../../../extension/dist/build-id.txt', import.meta.url));
}

/** Reads the build id on disk, re-reading only when the file changes; null when there is none. */
export function extensionBuildReader(file: string = extensionBuildFile()): () => string | null {
  let cached: { mtimeMs: number; id: string | null } | null = null;
  return () => {
    try {
      const { mtimeMs } = statSync(file);
      if (cached?.mtimeMs !== mtimeMs) {
        const id = readFileSync(file, 'utf8').trim();
        cached = { mtimeMs, id: /^[0-9a-f]{6,40}$/.test(id) ? id : null };
      }
      return cached.id;
    } catch {
      return null;
    }
  };
}
