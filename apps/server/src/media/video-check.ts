import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { FlowAspect, VideoResolution } from '@scenewright/shared';

const run = promisify(execFile);

export interface VideoExpectation {
  width: number;
  height: number;
  duration_s: number;
  /** Allowed difference between the probed and the requested duration. */
  tolerance_s?: number;
}

export interface VideoInfo {
  width: number;
  height: number;
  duration_s: number;
  has_audio: boolean;
}

export class VideoValidationError extends Error {
  override name = 'VideoValidationError';
}

/** Pixel size Flow produces for a resolution and aspect (short side x 16:9). */
export function expectedVideoSize(resolution: VideoResolution, aspect: FlowAspect): { width: number; height: number } {
  const short = Number(resolution.slice(0, -1));
  const long = Math.round((short * 16) / 9);
  return aspect === '9:16' ? { width: short, height: long } : { width: long, height: short };
}

interface ProbeOutput {
  streams?: { codec_type?: string; width?: number; height?: number }[];
  format?: { duration?: string };
}

/**
 * Validate a downloaded MP4 before it is reported as a result (ported from
 * Flow Kit's `stage_mp4`): ffprobe must find exactly one video stream with the
 * expected size and duration, then ffmpeg must decode every frame without an
 * error. Throws VideoValidationError on any mismatch or decode failure.
 */
export async function validateVideo(path: string, expect?: VideoExpectation): Promise<VideoInfo> {
  if (!path.toLowerCase().endsWith('.mp4')) throw new VideoValidationError(`Expected an .mp4 file: ${path}`);
  let probe: ProbeOutput;
  try {
    const { stdout } = await run(
      'ffprobe',
      ['-v', 'error', '-show_entries', 'stream=codec_type,width,height:format=duration', '-of', 'json', path],
      { timeout: 30_000 },
    );
    probe = JSON.parse(stdout) as ProbeOutput;
  } catch (error) {
    throw new VideoValidationError(`ffprobe could not read ${path}: ${(error as Error).message.split('\n')[0] ?? ''}`);
  }
  const streams = probe.streams ?? [];
  const video = streams.filter((stream) => stream.codec_type === 'video');
  const duration = Number(probe.format?.duration);
  if (video.length !== 1 || !video[0]?.width || !video[0].height || !Number.isFinite(duration)) {
    throw new VideoValidationError(`Expected one video stream with a duration in ${path}`);
  }
  const info: VideoInfo = {
    width: video[0].width,
    height: video[0].height,
    duration_s: duration,
    has_audio: streams.some((stream) => stream.codec_type === 'audio'),
  };
  if (expect) {
    if (info.width !== expect.width || info.height !== expect.height) {
      throw new VideoValidationError(`Expected ${expect.width}x${expect.height}, got ${info.width}x${info.height}`);
    }
    if (Math.abs(info.duration_s - expect.duration_s) > (expect.tolerance_s ?? 0.25)) {
      throw new VideoValidationError(`Expected ${expect.duration_s}s, got ${info.duration_s.toFixed(2)}s`);
    }
  }
  try {
    await run('ffmpeg', ['-nostdin', '-v', 'error', '-xerror', '-i', path, '-map', '0:v', '-map', '0:a?', '-f', 'null', '-'], {
      timeout: 120_000,
    });
  } catch (error) {
    throw new VideoValidationError(`Full decode failed for ${path}: ${(error as Error).message.split('\n')[0] ?? ''}`);
  }
  return info;
}
