import { copyFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, parse } from 'node:path';
import { BrandVideoSchema } from '@scenewright/shared';
import type { BrandVideo } from '@scenewright/shared';
import { num, probeMedia, runFfmpeg } from '../media/ffmpeg.js';
import { isFile } from '../post-production/workspace.js';
import { concatClips } from '../post-production/clip-ops.js';
import { channelDir } from './channel-rules.js';

/**
 * Channel branding, ported from /fk-brand-logo: optional intro and outro,
 * the channel logo in the bottom-right corner (it covers the generator's
 * watermark) and a 4K badge top-right on 4K masters.
 */
export class BrandAssetError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BrandAssetError';
  }
}

export interface ChannelAssets {
  icon: string;
  badge4k: string | null;
  intro: string | null;
  outro: string | null;
}

function firstExisting(paths: readonly string[]): string | null {
  return paths.find((path) => isFile(path)) ?? null;
}

export function channelIcon(channel: string): string | null {
  return firstExisting([join(channelDir(channel), `${channel}_icon.png`)]);
}

/** Intro and outro variants are picked by resolution, falling back to whatever exists. */
export function resolveChannelAssets(channel: string, width: number): ChannelAssets {
  const dir = channelDir(channel);
  const icon = channelIcon(channel);
  if (!icon) throw new BrandAssetError(`Icon not found: place ${channel}_icon.png in ${dir}`);
  const is4k = width >= 3840;
  const at = (name: string): string => join(dir, name);
  return {
    icon,
    badge4k: firstExisting([at('4k_icon.png')]),
    intro: firstExisting(is4k ? [at('intro_4k_2x.mp4'), at('intro_4k.mp4'), at('intro_1080.mp4')] : [at('intro_1080.mp4'), at('intro_4k_2x.mp4'), at('intro_4k.mp4')]),
    outro: firstExisting(is4k ? [at('outro_4k.mp4'), at('outro_1080.mp4')] : [at('outro_1080.mp4'), at('outro_4k.mp4')]),
  };
}

/**
 * Logo size and edge padding by the frame's short side: 4K 220/40,
 * 1080p 130/24, 720p 110/16, scaled down proportionally below 720p.
 */
export function logoGeometry(width: number, height: number): { size: number; pad: number } {
  const short = Math.min(width, height);
  if (short >= 2160) return { size: 220, pad: 40 };
  if (short >= 1080) return { size: 130, pad: 24 };
  if (short >= 720) return { size: 110, pad: 16 };
  return { size: Math.max(16, Math.round((110 * short) / 720)), pad: Math.max(4, Math.round((16 * short) / 720)) };
}

const ENCODE = ['-c:v', 'libx264', '-preset', 'fast', '-crf', '18', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '192k', '-ar', '48000', '-ac', '2', '-movflags', '+faststart'];

/** Re-encode a part to the main video's frame, fps and 48 kHz stereo so concat can copy. */
async function normalisePart(input: string, output: string, width: number, height: number, fps: number): Promise<void> {
  const info = await probeMedia(input);
  const args = ['-i', input];
  if (!info.audio) args.push('-f', 'lavfi', '-t', num(info.duration), '-i', 'anullsrc=r=48000:cl=stereo');
  args.push(
    '-vf', `scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=${fps}`,
    '-map', '0:v', '-map', info.audio ? '0:a' : '1:a', '-shortest',
    ...ENCODE, output,
  );
  await runFfmpeg(args);
}

export interface BrandResult {
  output: string;
  duration: number;
  width: number;
  height: number;
  intro: string | null;
  outro: string | null;
  logo: { path: string; size: number; pad: number };
  badge4k: string | null;
}

export async function brandVideo(raw: BrandVideo): Promise<BrandResult> {
  const input = BrandVideoSchema.parse(raw);
  if (!isFile(input.video_path)) throw new BrandAssetError(`Video not found: ${input.video_path}`);
  const main = await probeMedia(input.video_path);
  if (!main.video) throw new BrandAssetError(`No video stream in ${input.video_path}`);
  const { width, height } = main.video;
  const fps = Math.round(main.video.fps ?? 24) || 24;
  const assets = resolveChannelAssets(input.channel, width);
  const geometry = input.logo_size ? { size: input.logo_size, pad: logoGeometry(width, height).pad } : logoGeometry(width, height);
  const output = input.output_path ?? join(dirname(input.video_path), `${parse(input.video_path).name}_branded.mp4`);
  const intro = input.intro ? assets.intro : null;
  const outro = input.outro ? assets.outro : null;
  const badge = width >= 3840 ? assets.badge4k : null;

  const work = await mkdtemp(join(tmpdir(), 'sw-brand-'));
  try {
    const parts: string[] = [];
    for (const [name, source] of [['intro', intro], ['main', input.video_path], ['outro', outro]] as const) {
      if (!source) continue;
      const part = join(work, `${name}.mp4`);
      await normalisePart(source, part, width, height, fps);
      parts.push(part);
    }
    const joined = join(work, 'joined.mp4');
    await concatClips(parts, joined);

    const args = ['-i', joined, '-i', assets.icon];
    let filter = `[1:v]scale=${geometry.size}:${geometry.size},format=rgba[icon];[0:v][icon]overlay=W-w-${geometry.pad}:H-h-${geometry.pad}`;
    if (badge) {
      args.push('-i', badge);
      filter += '[logo];[2:v]scale=-1:180,format=rgba[badge];[logo][badge]overlay=W-w-40:40';
    }
    filter += '[vout]';
    const branded = join(work, 'branded.mp4');
    args.push('-filter_complex', filter, '-map', '[vout]', '-map', '0:a', '-c:v', 'libx264', '-preset', 'fast', '-crf', '18', '-pix_fmt', 'yuv420p', '-c:a', 'copy', '-movflags', '+faststart', branded);
    await runFfmpeg(args);
    // The work dir may be on another volume than the output, so copy rather than rename.
    await copyFile(branded, output);
    const info = await probeMedia(output);
    return {
      output,
      duration: info.duration,
      width,
      height,
      intro,
      outro,
      logo: { path: assets.icon, ...geometry },
      badge4k: badge,
    };
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}
