import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { runFfmpeg } from '../src/media/ffmpeg.js';

/** Temporary directories removed by `cleanupTempDirs` (call it in afterAll/afterEach). */
const dirs: string[] = [];

export function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

export function cleanupTempDirs(): void {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
}

export interface ClipOptions {
  duration: number;
  width?: number;
  height?: number;
  fps?: number;
  /** Sine frequency of the clip's own sound; null for a silent clip with no audio stream. */
  tone?: number | null;
  pattern?: 'testsrc' | 'testsrc2' | 'smptebars';
}

/** A short synthetic clip from ffmpeg's lavfi test sources. */
export async function makeClip(path: string, options: ClipOptions): Promise<string> {
  const { duration, width = 320, height = 240, fps = 24, tone = 440, pattern = 'testsrc' } = options;
  const args = ['-f', 'lavfi', '-i', `${pattern}=size=${width}x${height}:rate=${fps}:duration=${duration}`];
  if (tone !== null) args.push('-f', 'lavfi', '-i', `sine=frequency=${tone}:sample_rate=48000:duration=${duration}`);
  args.push('-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p');
  if (tone !== null) args.push('-c:a', 'aac', '-shortest');
  args.push(path);
  await runFfmpeg(args);
  return path;
}

/** A mono tone, e.g. a stand-in narration WAV or a music track. */
export async function makeTone(path: string, duration: number, frequency: number, sampleRate = 24000): Promise<string> {
  await runFfmpeg(['-f', 'lavfi', '-i', `sine=frequency=${frequency}:sample_rate=${sampleRate}:duration=${duration}`, '-ac', '1', path]);
  return path;
}

export async function makePng(path: string, width: number, height: number, color: string, alpha = 1): Promise<string> {
  await sharp({ create: { width, height, channels: 4, background: { ...hex(color), alpha } } }).png().toFile(path);
  return path;
}

function hex(color: string): { r: number; g: number; b: number } {
  const value = Number.parseInt(color.replace('#', ''), 16);
  return { r: (value >> 16) & 255, g: (value >> 8) & 255, b: value & 255 };
}

/** RGB of one pixel of a frame at `time` seconds, read back through ffmpeg and sharp. */
export async function pixelAt(video: string, time: number, x: number, y: number, workDir: string): Promise<{ r: number; g: number; b: number }> {
  const frame = join(workDir, `frame_${time}_${x}_${y}.png`);
  await runFfmpeg(['-ss', String(time), '-i', video, '-frames:v', '1', frame]);
  const { data, info } = await sharp(frame).raw().toBuffer({ resolveWithObject: true });
  const offset = (y * info.width + x) * info.channels;
  return { r: data[offset] ?? 0, g: data[offset + 1] ?? 0, b: data[offset + 2] ?? 0 };
}
