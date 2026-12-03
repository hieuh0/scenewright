import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { extname } from 'node:path';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { HttpError } from '../http/errors.js';

export const MEDIA_TYPES: Readonly<Record<string, string>> = {
  '.mp4': 'video/mp4',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
};

const RANGE = /^bytes=(\d*)-(\d*)$/;

/** Parse a single `Range: bytes=a-b` header against a file size. Null means "send the whole file". */
export function parseRange(header: string | undefined, size: number): { start: number; end: number } | null | 'unsatisfiable' {
  if (!header) return null;
  const match = RANGE.exec(header.trim());
  if (!match) return null; // multi-range or malformed: serve the full body, which RFC 9110 allows
  const [, a = '', b = ''] = match;
  if (a === '' && b === '') return null;
  let start: number;
  let end: number;
  if (a === '') {
    const suffix = Number(b);
    if (suffix === 0) return 'unsatisfiable';
    start = Math.max(0, size - suffix);
    end = size - 1;
  } else {
    start = Number(a);
    end = b === '' ? size - 1 : Math.min(Number(b), size - 1);
  }
  if (start >= size || start > end) return 'unsatisfiable';
  return { start, end };
}

/**
 * Stream a local file with a content type from its extension and byte-range
 * support (video elements seek with Range requests). `types` limits which
 * extensions may be served at all.
 */
export async function sendFile(request: FastifyRequest, reply: FastifyReply, path: string, types: Readonly<Record<string, string>>, cache = 'no-cache'): Promise<FastifyReply> {
  const type = types[extname(path).toLowerCase()];
  if (!type) throw new HttpError(415, `Refusing to serve ${extname(path) || 'extensionless'} files`);
  let size: number;
  try {
    const info = await stat(path);
    if (!info.isFile()) throw new HttpError(404, 'File not found');
    size = info.size;
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw new HttpError(404, 'File not found');
  }

  reply.header('Content-Type', type).header('Accept-Ranges', 'bytes').header('Cache-Control', cache);
  const range = parseRange(request.headers.range, size);
  if (range === 'unsatisfiable') {
    return reply.code(416).header('Content-Range', `bytes */${size}`).send();
  }
  if (range) {
    reply.code(206).header('Content-Range', `bytes ${range.start}-${range.end}/${size}`).header('Content-Length', range.end - range.start + 1);
    return reply.send(createReadStream(path, { start: range.start, end: range.end }));
  }
  reply.header('Content-Length', size);
  return reply.send(createReadStream(path));
}
