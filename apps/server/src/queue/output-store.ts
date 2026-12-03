import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { constants, copyFile, mkdir, realpath, stat } from 'node:fs/promises';
import { extname, isAbsolute, join, sep } from 'node:path';
import type { Project } from '@scenewright/shared';
import { slugify } from '../prompts/slugify.js';

const ALLOWED_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.mp4']);

export class OutputStoreError extends Error {
  override name = 'OutputStoreError';
}

/** `output/<project>/`: the project's slug plus its id prefix, so equal names never collide. */
export function projectOutputDir(outputRoot: string, project: Pick<Project, 'id' | 'name'>): string {
  const slug = slugify(project.name) || 'project';
  return join(outputRoot, `${slug}_${project.id.slice(0, 8)}`);
}

async function sha256(path: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
  return hash.digest('hex');
}

async function isInside(path: string, roots: readonly string[]): Promise<boolean> {
  for (const root of roots) {
    try {
      const real = await realpath(root);
      if (path === real || path.startsWith(real.endsWith(sep) ? real : real + sep)) return true;
    } catch {
      // A configured root that does not exist cannot contain the file.
    }
  }
  return false;
}

/**
 * Copy a file Chrome downloaded into the project's output directory. The path
 * comes from the extension, so it must be absolute, resolve inside one of the
 * configured download roots, and have a media extension. An existing file with
 * the same name is accepted only when its content is identical.
 */
export async function storeDownloadedFile(options: {
  sourcePath: string;
  downloadRoots: readonly string[];
  destinationDir: string;
  baseName: string;
}): Promise<string> {
  const { sourcePath, downloadRoots, destinationDir, baseName } = options;
  if (!isAbsolute(sourcePath)) throw new OutputStoreError(`Download path must be absolute: ${sourcePath}`);
  const extension = extname(sourcePath).toLowerCase();
  if (!ALLOWED_EXTENSIONS.has(extension)) throw new OutputStoreError(`Unexpected download type: ${extension || 'none'}`);
  let real: string;
  try {
    real = await realpath(sourcePath);
    if (!(await stat(real)).isFile()) throw new Error('not a file');
  } catch {
    throw new OutputStoreError(`Downloaded file not found: ${sourcePath}`);
  }
  if (!(await isInside(real, downloadRoots))) {
    throw new OutputStoreError(`Download is outside the allowed download folders: ${sourcePath}`);
  }
  await mkdir(destinationDir, { recursive: true });
  const destination = join(destinationDir, `${baseName}${extension === '.jpeg' ? '.jpg' : extension}`);
  try {
    await copyFile(real, destination, constants.COPYFILE_EXCL);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    if ((await sha256(real)) !== (await sha256(destination))) {
      throw new OutputStoreError(`A different file already exists at ${destination}`);
    }
  }
  return destination;
}
