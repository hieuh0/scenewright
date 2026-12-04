import type { SubtitleStyle } from '@scenewright/shared';
import type { TextLine } from '../media/text-layer.js';
import type { FrameSize } from './clip-ops.js';

/** Port of Flow Kit's scripts/generate_subtitles.py: SRT and WebVTT from narrator text. */

export interface SubtitleCue {
  index: number;
  start: number;
  end: number;
  text: string;
}

export interface TimedNarration {
  start: number;
  duration: number;
  text: string | null;
}

/** Split text into at most two lines of `maxChars`; anything past two lines is dropped. */
export function wrapSubtitleText(text: string, maxChars = 42): string {
  const words = text.trim().split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let current: string[] = [];
  let length = 0;
  for (const word of words) {
    const extra = current.length > 0 ? 1 : 0;
    if (current.length > 0 && length + extra + word.length > maxChars) {
      lines.push(current.join(' '));
      current = [word];
      length = word.length;
    } else {
      current.push(word);
      length += extra + word.length;
    }
  }
  if (current.length > 0) lines.push(current.join(' '));
  return lines.slice(0, 2).join('\n');
}

/**
 * One cue per narrated scene, starting with the scene and ending `buffer`
 * before its cut (at least 2s, as in Flow Kit, but never past the scene).
 */
export function buildCues(scenes: readonly TimedNarration[], buffer: number): SubtitleCue[] {
  const cues: SubtitleCue[] = [];
  for (const scene of scenes) {
    const text = scene.text?.trim();
    if (!text) continue;
    const length = Math.min(scene.duration, Math.max(2, scene.duration - buffer));
    cues.push({ index: cues.length + 1, start: scene.start, end: scene.start + length, text: wrapSubtitleText(text) });
  }
  return cues;
}

function timestamp(seconds: number, separator: ',' | '.'): string {
  const totalMs = Math.max(0, Math.round(seconds * 1000));
  const ms = totalMs % 1000;
  const totalSeconds = Math.floor(totalMs / 1000);
  const pad = (value: number, width = 2): string => String(value).padStart(width, '0');
  return `${pad(Math.floor(totalSeconds / 3600))}:${pad(Math.floor((totalSeconds % 3600) / 60))}:${pad(totalSeconds % 60)}${separator}${pad(ms, 3)}`;
}

export function toSrt(cues: readonly SubtitleCue[]): string {
  return cues.map((cue) => `${cue.index}\n${timestamp(cue.start, ',')} --> ${timestamp(cue.end, ',')}\n${cue.text}\n`).join('\n');
}

export function toVtt(cues: readonly SubtitleCue[]): string {
  const body = cues.map((cue) => `${cue.index}\n${timestamp(cue.start, '.')} --> ${timestamp(cue.end, '.')}\n${cue.text}\n`);
  return ['WEBVTT\n', ...body].join('\n');
}

/** Colours of Flow Kit's libass styles, converted from &HAABBGGRR to #RRGGBB. */
const STYLE_COLORS: Record<SubtitleStyle, { fill: string; outline: string }> = {
  cinematic_gold: { fill: '#E6C280', outline: '#0A0808' },
  clean_white: { fill: '#FFFFFF', outline: '#000000' },
  cyber_amber: { fill: '#FFD700', outline: '#200000' },
  emerald_hud: { fill: '#C0FFC0', outline: '#002000' },
};

/** Average glyph width of the subtitle font, in em. */
const AVERAGE_GLYPH_EM = 0.55;

/** Bottom-centred lines for one cue. */
export function subtitleLines(cue: SubtitleCue, style: SubtitleStyle, frame: FrameSize): TextLine[] {
  const colors = STYLE_COLORS[style];
  const lines = cue.text.split('\n');
  // Shrink to fit the longest line in 90% of the width (a vertical frame is narrow: a 42-character
  // line at the usual size overflowed 720 px). An average glyph is about 0.55 em wide.
  const longest = Math.max(1, ...lines.map((line) => [...line].length));
  const fitting = (frame.width * 0.9) / (longest * AVERAGE_GLYPH_EM);
  const fontSize = Math.max(12, Math.round(Math.min(Math.min(frame.width, frame.height) * 0.055, fitting)));
  const lineHeight = fontSize * 1.25;
  const bottom = frame.height - frame.height * 0.1;
  return lines.map((text, index) => ({
    text,
    x: frame.width / 2,
    y: bottom - (lines.length - 1 - index) * lineHeight,
    anchor: 'middle',
    fontSize,
    fill: colors.fill,
    stroke: colors.outline,
    strokeWidth: Math.max(1, fontSize / 12),
    shadow: Math.max(1, fontSize / 16),
  }));
}
