import { CommandNotFoundError, runProcess, tail } from './process.js';

/** `FFMPEG_BIN` / `FFPROBE_BIN` override the binaries found on PATH. */
export function ffmpegBin(): string {
  return process.env.FFMPEG_BIN || 'ffmpeg';
}

export function ffprobeBin(): string {
  return process.env.FFPROBE_BIN || 'ffprobe';
}

export class MediaToolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MediaToolError';
  }
}

const DEFAULT_TIMEOUT_MS = 30 * 60 * 1000;

/** Run ffmpeg with `-y -hide_banner -loglevel error` and fail loudly on a non-zero exit. */
export async function runFfmpeg(args: readonly string[], timeoutMs = DEFAULT_TIMEOUT_MS): Promise<void> {
  let result;
  try {
    result = await runProcess(ffmpegBin(), ['-y', '-hide_banner', '-loglevel', 'error', ...args], { timeoutMs });
  } catch (error) {
    if (error instanceof CommandNotFoundError) {
      throw new MediaToolError('ffmpeg not found: install it or set FFMPEG_BIN');
    }
    throw error;
  }
  if (result.code !== 0) {
    throw new MediaToolError(`ffmpeg failed (exit ${result.code}): ${tail(result.stderr) || 'no output'}`);
  }
}

export interface VideoStreamInfo {
  codec: string;
  width: number;
  height: number;
  fps: number | null;
}

export interface AudioStreamInfo {
  codec: string;
  sampleRate: number | null;
  channels: number | null;
}

export interface MediaInfo {
  duration: number;
  video: VideoStreamInfo | null;
  audio: AudioStreamInfo | null;
}

interface ProbeStream {
  codec_type?: string;
  codec_name?: string;
  width?: number;
  height?: number;
  avg_frame_rate?: string;
  sample_rate?: string;
  channels?: number;
}

interface ProbeOutput {
  streams?: ProbeStream[];
  format?: { duration?: string };
}

function parseRate(rate: string | undefined): number | null {
  if (!rate) return null;
  const [num, den] = rate.split('/').map(Number);
  if (num === undefined || !Number.isFinite(num)) return null;
  if (den === undefined) return num;
  return den > 0 ? num / den : null;
}

/** Duration and first video/audio stream of a media file. */
export async function probeMedia(path: string): Promise<MediaInfo> {
  let result;
  try {
    result = await runProcess(
      ffprobeBin(),
      ['-v', 'error', '-show_entries', 'format=duration:stream=codec_type,codec_name,width,height,avg_frame_rate,sample_rate,channels', '-of', 'json', path],
      { timeoutMs: 60_000 },
    );
  } catch (error) {
    if (error instanceof CommandNotFoundError) {
      throw new MediaToolError('ffprobe not found: install ffmpeg or set FFPROBE_BIN');
    }
    throw error;
  }
  if (result.code !== 0) {
    throw new MediaToolError(`ffprobe failed for ${path}: ${tail(result.stderr) || 'no output'}`);
  }
  let parsed: ProbeOutput;
  try {
    parsed = JSON.parse(result.stdout) as ProbeOutput;
  } catch {
    throw new MediaToolError(`ffprobe returned unreadable output for ${path}`);
  }
  const streams = parsed.streams ?? [];
  const v = streams.find((s) => s.codec_type === 'video');
  const a = streams.find((s) => s.codec_type === 'audio');
  const duration = Number(parsed.format?.duration);
  if (!Number.isFinite(duration)) throw new MediaToolError(`ffprobe reported no duration for ${path}`);
  return {
    duration,
    video:
      v && typeof v.width === 'number' && typeof v.height === 'number'
        ? { codec: v.codec_name ?? 'unknown', width: v.width, height: v.height, fps: parseRate(v.avg_frame_rate) }
        : null,
    audio: a
      ? {
          codec: a.codec_name ?? 'unknown',
          sampleRate: a.sample_rate ? Number(a.sample_rate) : null,
          channels: a.channels ?? null,
        }
      : null,
  };
}

/** Format a number for an ffmpeg filter argument (no exponent, bounded precision). */
export function num(value: number): string {
  if (!Number.isFinite(value)) throw new MediaToolError(`Invalid numeric filter value: ${value}`);
  return String(Math.round(value * 1000) / 1000);
}
