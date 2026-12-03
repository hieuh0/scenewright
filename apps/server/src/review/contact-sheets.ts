import { mkdir, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import sharp from 'sharp';
import { num, runFfmpeg } from '../media/ffmpeg.js';
import { textLayerSvg } from '../media/text-layer.js';

/**
 * Frames sampled from a clip and tiled into contact sheets for a vision
 * reviewer. Timestamps are drawn with sharp, so they appear even on ffmpeg
 * builds without drawtext (Flow Kit fell back to untimestamped sheets there).
 */
export interface SheetConfig {
  maxFrames: number;
  cols: number;
  rows: number;
  frameWidth: number;
}

function intFromEnv(name: string, fallback: number): number {
  const value = Number(process.env[name]);
  return Number.isInteger(value) && value > 0 ? value : fallback;
}

export function sheetConfigFromEnv(): SheetConfig {
  return {
    maxFrames: intFromEnv('REVIEW_MAX_FRAMES', 64),
    cols: intFromEnv('REVIEW_SHEET_COLS', 3),
    rows: intFromEnv('REVIEW_SHEET_ROWS', 3),
    frameWidth: 320,
  };
}

export interface ContactSheets {
  sheets: string[];
  frames: number;
  /** Seconds between sampled frames before any thinning. */
  interval: number;
}

/** Evenly thin a frame list down to `max`, keeping order. */
export function sampleFrames<T>(frames: readonly T[], max: number): T[] {
  if (frames.length <= max) return [...frames];
  const step = frames.length / max;
  return Array.from({ length: max }, (_, i) => frames[Math.floor(i * step)] as T);
}

/** Largest column count up to `cols` that divides `count`, so no cell is left empty. */
export function gridFor(count: number, cols: number): { cols: number; rows: number } {
  let best = 1;
  for (let c = 1; c <= Math.min(cols, count); c += 1) if (count % c === 0) best = c;
  return { cols: best, rows: Math.ceil(count / best) };
}

export function formatClock(seconds: number): string {
  const ms = Math.round(seconds * 1000);
  const s = Math.floor(ms / 1000);
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}.${String(Math.floor((ms % 1000) / 10)).padStart(2, '0')}`;
}

export async function createContactSheets(videoPath: string, fps: number, outDir: string, config: SheetConfig = sheetConfigFromEnv()): Promise<ContactSheets> {
  const framesDir = join(outDir, 'frames');
  await rm(framesDir, { recursive: true, force: true });
  await mkdir(framesDir, { recursive: true });
  await runFfmpeg(['-i', videoPath, '-vf', `fps=${num(fps)},scale=${config.frameWidth}:-2`, '-q:v', '2', join(framesDir, 'frame_%04d.jpg')]);
  const all = (await readdir(framesDir)).filter((name) => name.endsWith('.jpg')).sort();
  if (all.length === 0) throw new Error(`No frames extracted from ${videoPath}`);
  const indexed = all.map((name, index) => ({ path: join(framesDir, name), time: index / fps }));
  const frames = sampleFrames(indexed, config.maxFrames);

  const first = await sharp(frames[0]?.path ?? '').metadata();
  const cellW = first.width ?? config.frameWidth;
  const cellH = first.height ?? Math.round((config.frameWidth * 9) / 16);
  const fontSize = Math.max(10, Math.round(cellH / 12));
  const perSheet = config.cols * config.rows;
  const sheets: string[] = [];

  for (let start = 0; start < frames.length; start += perSheet) {
    const chunk = frames.slice(start, start + perSheet);
    const grid = gridFor(chunk.length, config.cols);
    const composites = await Promise.all(
      chunk.map(async (frame, i) => {
        const label = textLayerSvg(cellW, cellH, [
          { text: formatClock(frame.time), x: 5, y: fontSize + 4, anchor: 'start', fontSize, fill: '#FFFFFF', stroke: '#000000', strokeWidth: 2 },
        ]);
        const cell = await sharp(frame.path)
          .resize(cellW, cellH, { fit: 'contain', background: '#000000' })
          .composite([{ input: Buffer.from(label) }])
          .toBuffer();
        return { input: cell, left: (i % grid.cols) * cellW, top: Math.floor(i / grid.cols) * cellH };
      }),
    );
    const sheet = join(outDir, `sheet_${String(sheets.length).padStart(2, '0')}.jpg`);
    await sharp({ create: { width: grid.cols * cellW, height: grid.rows * cellH, channels: 3, background: '#000000' } })
      .composite(composites)
      .jpeg({ quality: 90 })
      .toFile(sheet);
    sheets.push(sheet);
  }
  await rm(framesDir, { recursive: true, force: true });
  return { sheets, frames: frames.length, interval: 1 / fps };
}
