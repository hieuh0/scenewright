import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { TextOverlayMapSchema } from '@scenewright/shared';
import type { TextOverlayItem, TextOverlayMap, TextOverlayStyle } from '@scenewright/shared';
import type { TextAnchor, TextLine } from '../media/text-layer.js';
import type { FrameSize } from './clip-ops.js';

/**
 * Burned-in data callouts (dates, names, stats, costs), ported from Flow
 * Kit's /fk-gen-text-overlays and /fk-concat-fit-narrator. Sizes are Flow
 * Kit's 1080p values scaled by the frame's short side, so 4K gets the 4K sizes.
 */
const STYLES: Record<TextOverlayStyle, { size1080: number; fill: string }> = {
  stat: { size1080: 42, fill: '#FFFFFF' },
  cost: { size1080: 42, fill: '#FFD700' },
  date: { size1080: 39, fill: '#00FFFF' },
  name: { size1080: 39, fill: '#FFFFFF' },
};

const ALIGNMENTS: readonly TextAnchor[] = ['start', 'middle', 'end'];

/** Lines for one scene: horizontal alignment cycles left, centre, right by display_order. */
export function overlayLines(items: readonly TextOverlayItem[], displayOrder: number, frame: FrameSize): TextLine[] {
  const scale = Math.min(frame.width, frame.height) / 1080;
  const anchor = ALIGNMENTS[displayOrder % 3] ?? 'middle';
  const margin = 40 * scale;
  const x = anchor === 'start' ? margin : anchor === 'end' ? frame.width - margin : frame.width / 2;
  return items.map((item, index) => {
    const style = STYLES[item.style];
    const fontSize = style.size1080 * scale;
    return {
      text: item.text,
      x,
      // First line at 25% of the height; the second one line-height below.
      y: frame.height * 0.25 + index * 60 * scale + fontSize,
      anchor,
      fontSize,
      fill: style.fill,
      stroke: '#000000',
      strokeWidth: Math.max(1, 4 * scale),
    };
  });
}

/** Visible from 0.5s until 0.5s before the cut, as in Flow Kit. */
export function overlayWindow(duration: number): { start: number; end: number } {
  const start = Math.min(0.5, duration / 4);
  return { start, end: Math.max(start, duration - 0.5) };
}

/** Saved overlays of one video live next to its renders. */
export function overlaysFile(videoDir: string): string {
  return join(videoDir, 'text_overlays.json');
}

export async function loadOverlays(videoDir: string): Promise<TextOverlayMap | null> {
  let raw: string;
  try {
    raw = await readFile(overlaysFile(videoDir), 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
  const parsed = TextOverlayMapSchema.safeParse(JSON.parse(raw));
  if (!parsed.success) throw new Error(`Saved text overlays are invalid: ${parsed.error.message}`);
  return parsed.data;
}

export async function saveOverlays(videoDir: string, overlays: TextOverlayMap): Promise<string> {
  await mkdir(videoDir, { recursive: true });
  const file = overlaysFile(videoDir);
  await writeFile(file, `${JSON.stringify(overlays, null, 2)}\n`, 'utf8');
  return file;
}
