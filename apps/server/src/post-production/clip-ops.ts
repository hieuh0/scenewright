import { rm, writeFile } from 'node:fs/promises';
import { num, probeMedia, runFfmpeg } from '../media/ffmpeg.js';

/**
 * ffmpeg building blocks ported from Flow Kit's post_process.py and the
 * concat skills. Every clip is re-encoded to one shape (h264 yuv420p at a
 * fixed fps, AAC 48 kHz stereo) so the final concat can stream-copy.
 */

export interface FrameSize {
  width: number;
  height: number;
}

const VIDEO_ENCODE = ['-c:v', 'libx264', '-preset', 'fast', '-crf', '18', '-pix_fmt', 'yuv420p'];
const AUDIO_ENCODE = ['-c:a', 'aac', '-b:a', '192k', '-ar', '48000', '-ac', '2'];
const FASTSTART = ['-movflags', '+faststart'];

function scalePad({ width, height }: FrameSize, fps: number): string {
  return (
    `scale=${width}:${height}:force_original_aspect_ratio=decrease,` +
    `pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=${fps}`
  );
}

/**
 * How long a scene runs in the film. With narration: narration + buffer,
 * never past the end of the clip. Without: the rest of the clip after the
 * skipped head.
 */
export function computeCut(clipDuration: number, skipHead: number, narrationDuration: number | null, buffer: number): number {
  const available = Math.max(0, clipDuration - skipHead);
  if (available <= 0) throw new Error(`Clip is ${clipDuration}s, shorter than the ${skipHead}s head skip`);
  if (narrationDuration === null) return round3(available);
  return round3(Math.min(narrationDuration + buffer, available));
}

function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

export interface PrepareClipOptions {
  input: string;
  output: string;
  size: FrameSize;
  fps: number;
  skipHead: number;
  duration: number;
  /** Clip has an audio stream; a silent track is synthesised otherwise. */
  hasAudio: boolean;
  narration?: { path: string; sfxVolume: number; narrationVolume: number };
}

/**
 * Trim, normalise and (optionally) mix narration into one scene clip in a
 * single pass. Narration starts at 0 of the trimmed clip; the clip's own sound
 * effects are ducked under it. `amix` uses `duration=first` so the output is
 * the clip's length; `apad` is avoided (it never ends).
 */
export async function prepareSceneClip(options: PrepareClipOptions): Promise<void> {
  const { input, output, size, fps, skipHead, duration, hasAudio, narration } = options;
  const args: string[] = [];
  if (skipHead > 0) args.push('-ss', num(skipHead));
  args.push('-i', input);
  let nextInput = 1;
  let baseAudio = '0:a';
  if (!hasAudio) {
    args.push('-f', 'lavfi', '-t', num(duration + skipHead + 1), '-i', 'anullsrc=r=48000:cl=stereo');
    baseAudio = `${nextInput}:a`;
    nextInput += 1;
  }
  const filters = [`[0:v]${scalePad(size, fps)}[vout]`];
  if (narration) {
    args.push('-i', narration.path);
    filters.push(
      `[${baseAudio}]aresample=48000,volume=${num(narration.sfxVolume)}[bg]`,
      `[${nextInput}:a]aresample=48000,volume=${num(narration.narrationVolume)}[fg]`,
      '[bg][fg]amix=inputs=2:duration=first[aout]',
    );
  } else {
    filters.push(`[${baseAudio}]aresample=48000[aout]`);
  }
  args.push(
    '-t', num(duration),
    '-filter_complex', filters.join(';'),
    '-map', '[vout]', '-map', '[aout]',
    ...VIDEO_ENCODE, ...AUDIO_ENCODE, ...FASTSTART,
    output,
  );
  await runFfmpeg(args);
}

export interface Layer {
  png: string;
  start: number;
  end: number;
}

/** Composite full-frame PNG layers onto a video, each visible in its own time window. */
export async function burnLayers(input: string, layers: readonly Layer[], output: string): Promise<void> {
  if (layers.length === 0) throw new Error('burnLayers needs at least one layer');
  const args = ['-i', input];
  for (const layer of layers) args.push('-i', layer.png);
  const filters = layers.map((layer, index) => {
    const from = index === 0 ? '[0:v]' : `[v${index}]`;
    const to = index === layers.length - 1 ? '[vout]' : `[v${index + 1}]`;
    return `${from}[${index + 1}:v]overlay=0:0:enable='between(t,${num(layer.start)},${num(layer.end)})'${to}`;
  });
  args.push(
    '-filter_complex', filters.join(';'),
    '-map', '[vout]', '-map', '0:a?',
    ...VIDEO_ENCODE, '-c:a', 'copy', ...FASTSTART,
    output,
  );
  await runFfmpeg(args);
}

export interface ChainScene {
  chain_type: string;
}

/**
 * Group consecutive scenes into segments: a CONTINUATION joins the segment of
 * the scene before it, anything else starts a new one. Returns index groups.
 */
export function groupChainSegments(scenes: readonly ChainScene[]): number[][] {
  const segments: number[][] = [];
  scenes.forEach((scene, index) => {
    const current = segments.at(-1);
    if (scene.chain_type === 'CONTINUATION' && current) current.push(index);
    else segments.push([index]);
  });
  return segments;
}

/**
 * xfade/acrossfade filter graph for N clips with the given durations.
 * Returns the graph and each clip's start offset within the merged output.
 */
export function buildCrossfadeFilter(durations: readonly number[], fade: number): { filter: string; starts: number[] } {
  if (durations.length < 2) throw new Error('A crossfade needs at least two clips');
  const video: string[] = [];
  const audio: string[] = [];
  const starts = [0];
  let cumulative = durations[0] ?? 0;
  for (let i = 0; i < durations.length - 1; i += 1) {
    const offset = cumulative - fade;
    if (offset <= 0) throw new Error(`Clip ${i} is too short for a ${fade}s crossfade`);
    const vin = i === 0 ? '[0:v][1:v]' : `[v${i}][${i + 1}:v]`;
    const vout = i === durations.length - 2 ? '[vout]' : `[v${i + 1}]`;
    video.push(`${vin}xfade=transition=fade:duration=${num(fade)}:offset=${num(offset)}${vout}`);
    const ain = i === 0 ? '[0:a][1:a]' : `[a${i}][${i + 1}:a]`;
    const aout = i === durations.length - 2 ? '[aout]' : `[a${i + 1}]`;
    audio.push(`${ain}acrossfade=d=${num(fade)}${aout}`);
    starts.push(round3(offset));
    cumulative = offset + (durations[i + 1] ?? 0);
  }
  return { filter: [...video, ...audio].join(';'), starts };
}

/** Cross-dissolve the clips of one chain into a single file. */
export async function crossfadeClips(inputs: readonly string[], durations: readonly number[], fade: number, output: string): Promise<number[]> {
  const { filter, starts } = buildCrossfadeFilter(durations, fade);
  const args: string[] = [];
  for (const input of inputs) args.push('-i', input);
  args.push(
    '-filter_complex', filter,
    '-map', '[vout]', '-map', '[aout]',
    ...VIDEO_ENCODE, ...AUDIO_ENCODE, ...FASTSTART,
    output,
  );
  await runFfmpeg(args);
  return starts;
}

/** Concat-demuxer list line; single quotes are escaped the way ffmpeg expects. */
export function concatListLine(path: string): string {
  return `file '${path.replace(/\\/g, '/').replace(/'/g, "'\\''")}'`;
}

/** Join already-normalised clips without re-encoding. */
export async function concatClips(inputs: readonly string[], output: string): Promise<void> {
  if (inputs.length === 0) throw new Error('Nothing to concatenate');
  const listFile = `${output}.concat.txt`;
  await writeFile(listFile, `${inputs.map(concatListLine).join('\n')}\n`, 'utf8');
  try {
    await runFfmpeg(['-f', 'concat', '-safe', '0', '-i', listFile, '-c', 'copy', ...FASTSTART, output]);
  } finally {
    await rm(listFile, { force: true });
  }
}

export interface MusicOptions {
  volume: number;
  fadeIn: number;
  fadeOut: number;
}

/**
 * Lay a music bed under the film's audio. The track loops if it is shorter
 * than the film and fades in and out; the original audio stays at full level.
 */
export async function addMusicBed(input: string, music: string, output: string, options: MusicOptions): Promise<void> {
  const { duration } = await probeMedia(input);
  const fadeOutStart = Math.max(0, duration - options.fadeOut);
  const filter =
    `[1:a]aresample=48000,volume=${num(options.volume)},` +
    `afade=t=in:st=0:d=${num(options.fadeIn)},afade=t=out:st=${num(fadeOutStart)}:d=${num(options.fadeOut)}[music];` +
    '[0:a][music]amix=inputs=2:duration=first:normalize=0[aout]';
  await runFfmpeg([
    '-i', input,
    '-stream_loop', '-1', '-i', music,
    '-filter_complex', filter,
    '-map', '0:v', '-map', '[aout]',
    '-c:v', 'copy', ...AUDIO_ENCODE,
    '-t', num(duration),
    ...FASTSTART,
    output,
  ]);
}
