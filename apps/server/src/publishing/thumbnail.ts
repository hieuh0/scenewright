import { mkdir } from 'node:fs/promises';
import { dirname, join, parse } from 'node:path';
import type { Database } from 'better-sqlite3';
import sharp, { type OverlayOptions } from 'sharp';
import { ThumbnailComposeSchema, ThumbnailJobRequestSchema } from '@scenewright/shared';
import type { Project, QueueJob, ThumbnailCompose, ThumbnailJobRequest } from '@scenewright/shared';
import { HttpError } from '../http/errors.js';
import { textLayerSvg, type TextLine } from '../media/text-layer.js';
import { resolveModelLabel, resolveReferences } from '../pipelines/job-factory.js';
import { insertQueueJob } from '../repositories/queue-job-repository.js';

/**
 * Thumbnails, ported from /fk-thumbnail and the thumbnail step of
 * /fk-brand-logo. The image itself is generated in Flow like any other image:
 * this module only queues the job. Text and logo are composited locally.
 */
export const THUMBNAIL_SIZE = { width: 1280, height: 720 };

/**
 * Queue the thumbnail image like any other Flow image job: the job carries the
 * project in its `project_id` column (so `GET /jobs?project_id=` lists it), the
 * default image model, and the Flow references of the named characters.
 * Fails with 409 when a named character has no usable reference in Flow yet.
 */
export function queueThumbnailJob(db: Database, project: Pick<Project, 'id'>, raw: ThumbnailJobRequest): QueueJob {
  const input = ThumbnailJobRequestSchema.parse(raw);
  const refs = resolveReferences(db, project.id, input.character_names);
  if (!refs.ok) throw new HttpError(409, `Cannot queue the thumbnail: ${refs.reason}`);
  return insertQueueJob(db, {
    kind: 'image',
    driver: input.driver,
    prompt: input.prompt,
    orientation: input.orientation,
    project_id: project.id,
    extra: {
      purpose: 'thumbnail',
      target: null,
      model_label: resolveModelLabel(db, 'image'),
      ingredients: refs.refs,
      character_names: input.character_names,
      ...(input.variant !== undefined ? { variant: input.variant } : {}),
    },
  });
}

/** Shrink a font until a line of `text` roughly fits `maxWidth` (bold sans is about 0.6 em per glyph). */
export function fitFontSize(text: string, preferred: number, maxWidth: number): number {
  const estimated = [...text].length * preferred * 0.6;
  return estimated <= maxWidth ? preferred : Math.max(12, Math.floor((preferred * maxWidth) / estimated));
}

/** Hook line in bold gold with a heavy outline at the top, context line in white below it. */
export function thumbnailLines(line1: string | undefined, line2: string | undefined, width: number): TextLine[] {
  const lines: TextLine[] = [];
  const maxWidth = width - 80;
  let y = 40;
  if (line1) {
    const size = fitFontSize(line1, 104, maxWidth);
    y += size;
    lines.push({ text: line1, x: width / 2, y, anchor: 'middle', fontSize: size, fill: '#FFD700', stroke: '#B00000', strokeWidth: Math.max(4, size / 12), shadow: 4 });
  }
  if (line2) {
    const size = fitFontSize(line2, 56, maxWidth);
    y += size + 20;
    lines.push({ text: line2, x: width / 2, y, anchor: 'middle', fontSize: size, fill: '#FFFFFF', stroke: '#000000', strokeWidth: Math.max(3, size / 12), shadow: 3 });
  }
  return lines;
}

export interface ComposedThumbnail {
  output: string;
  width: number;
  height: number;
}

/**
 * Letterbox the image to 1280x720, draw the two text lines and put the
 * channel logo (72 px) in the bottom-right corner, 16 px from the edges.
 */
export async function composeThumbnail(raw: ThumbnailCompose): Promise<ComposedThumbnail> {
  const input = ThumbnailComposeSchema.parse(raw);
  const { width, height } = THUMBNAIL_SIZE;
  const output = input.output_path ?? join(dirname(input.image_path), `${parse(input.image_path).name}_final.png`);
  await mkdir(dirname(output), { recursive: true });

  const layers: OverlayOptions[] = [];
  const lines = thumbnailLines(input.line1, input.line2, width);
  if (lines.length > 0) layers.push({ input: Buffer.from(textLayerSvg(width, height, lines)), left: 0, top: 0 });
  if (input.logo_path) {
    const logo = await sharp(input.logo_path).resize(72, 72, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } }).png().toBuffer();
    layers.push({ input: logo, left: width - 72 - 16, top: height - 72 - 16 });
  }

  const base = await sharp(input.image_path)
    .resize(width, height, { fit: 'contain', background: '#000000' })
    .png()
    .toBuffer();
  const info = await sharp(base).composite(layers).png().toFile(output);
  return { output, width: info.width, height: info.height };
}
