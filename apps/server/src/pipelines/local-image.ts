import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import type { Project } from '@scenewright/shared';
import { projectOutputDir } from '../config/paths.js';
import { HttpError } from '../http/errors.js';
import { imageSizeFromBuffer, readImageInfo } from '../media/image-size.js';
import type { LocalFile } from '../queue/job-extra.js';

// Local images that jobs upload to Flow: checked, kept under the project's output folder, served to the extension.

const IMAGE_MIME = { png: 'image/png', jpeg: 'image/jpeg', webp: 'image/webp' } as const;

/** A local PNG, JPEG or WebP image as a job serves it to the extension; 400 when it is not one. */
export async function localImageFile(path: string): Promise<LocalFile> {
  let info;
  try {
    info = await readImageInfo(path);
  } catch (error) {
    throw new HttpError(400, `Cannot upload ${path}: ${(error as Error).message}`);
  }
  return { path, mime: IMAGE_MIME[info.format], file_name: basename(path) };
}

/** Largest image the dashboard may send to `POST /projects/:id/uploads/file` or `/files`. */
export const UPLOAD_FILE_MAX_BYTES = 30 * 1024 * 1024;

const UPLOAD_EXTENSIONS = { png: 'png', jpeg: 'jpg', webp: 'webp' } as const;

/**
 * Save image bytes sent by the dashboard under the project's output folder
 * (`<project>/uploads/`), so an upload job can serve them to the extension.
 * Returns the absolute path. Throws 400 when the bytes are not PNG, JPEG or WebP.
 */
export async function storeUploadedImage(project: Project, bytes: Buffer, fileName: string | undefined, root: string): Promise<string> {
  const info = imageSizeFromBuffer(bytes);
  if (!info || info.width <= 0 || info.height <= 0) throw new HttpError(400, 'The file is not a PNG, JPEG or WebP image');
  const stem = (fileName ?? '').replace(/\.[^.]*$/, '').replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'image';
  const dir = join(projectOutputDir(project, root), 'uploads');
  await mkdir(dir, { recursive: true });
  const path = join(dir, `${stem}-${randomUUID().slice(0, 8)}.${UPLOAD_EXTENSIONS[info.format]}`);
  await writeFile(path, bytes);
  return path;
}
