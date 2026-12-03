import { existsSync, readFileSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { probeMedia, runFfmpeg } from '../src/media/ffmpeg.js';
import { runProcess } from '../src/media/process.js';
import { createTestApp, json } from './helpers.js';
import { cleanupTempDirs, makeClip, makeTone, tempDir } from './media-helpers.js';

/**
 * Acceptance: from two existing scene clips, build a final film with
 * narration-length cuts, narration mixed over the clips' sound, a music bed,
 * burned text overlays and burned subtitles, then verify it with ffprobe.
 */

interface Created {
  id: string;
}

interface Region {
  left: number;
  top: number;
  width: number;
  height: number;
}

async function countPixels(png: string, region: Region, match: (r: number, g: number, b: number) => boolean): Promise<number> {
  const { data, info } = await sharp(png).raw().toBuffer({ resolveWithObject: true });
  let count = 0;
  for (let y = region.top; y < Math.min(info.height, region.top + region.height); y += 1) {
    for (let x = region.left; x < Math.min(info.width, region.left + region.width); x += 1) {
      const i = (y * info.width + x) * info.channels;
      if (match(data[i] ?? 0, data[i + 1] ?? 0, data[i + 2] ?? 0)) count += 1;
    }
  }
  return count;
}

async function frameAt(video: string, time: number, out: string): Promise<string> {
  await runFfmpeg(['-ss', String(time), '-i', video, '-frames:v', '1', out]);
  return out;
}

const isCyan = (r: number, g: number, b: number): boolean => r < 90 && g > 190 && b > 190;
const isWhite = (r: number, g: number, b: number): boolean => r > 235 && g > 235 && b > 235;

describe('final film assembly', () => {
  let app: FastifyInstance;
  let home: string;
  let media: string;
  let videoId: string;
  const sceneIds: string[] = [];
  const previousHome = process.env.SCENEWRIGHT_HOME;

  beforeAll(async () => {
    home = tempDir('sw-film-home-');
    media = tempDir('sw-film-media-');
    process.env.SCENEWRIGHT_HOME = home;
    app = createTestApp();

    const project = json<Created>(await app.inject({ method: 'POST', url: '/projects', payload: { name: 'Film Test' } }), 201);
    videoId = json<Created>(
      await app.inject({ method: 'POST', url: `/projects/${project.id}/videos`, payload: { title: 'Pilot Cut', orientation: 'HORIZONTAL' } }),
      201,
    ).id;

    // Two "Flow" clips: 4s each with their own sound effects track.
    const clipA = await makeClip(join(media, 'a.mp4'), { duration: 4, width: 640, height: 360, tone: 440, pattern: 'testsrc' });
    const clipB = await makeClip(join(media, 'b.mp4'), { duration: 4, width: 640, height: 360, tone: 660, pattern: 'testsrc2' });

    const first = json<Created>(
      await app.inject({ method: 'POST', url: `/videos/${videoId}/scenes`, payload: { prompt: 'Pip looks at the sea', narrator_text: 'Pip watches the storm roll in over the old lighthouse.' } }),
      201,
    );
    const second = json<Created>(
      await app.inject({
        method: 'POST',
        url: `/videos/${videoId}/scenes`,
        payload: { prompt: 'Pip climbs the stairs', chain_type: 'CONTINUATION', parent_scene_id: first.id, narrator_text: 'He climbs the stairs to light the lamp.' },
      }),
      201,
    );
    sceneIds.push(first.id, second.id);
    for (const [id, clip] of [[first.id, clipA], [second.id, clipB]] as const) {
      json(await app.inject({ method: 'PATCH', url: `/scenes/${id}`, payload: { horizontal_video_url: clip, horizontal_video_status: 'COMPLETED' } }), 200);
    }

    // Narration WAVs where the narrate step writes them (24 kHz mono, like OmniVoice).
    const tts = join(home, 'output', `film_test_${project.id.slice(0, 8)}`, 'tts');
    await mkdir(tts, { recursive: true });
    await makeTone(join(tts, `scene_000_${first.id}.wav`), 1.5, 880);
    await makeTone(join(tts, `scene_001_${second.id}.wav`), 2.2, 990);
  }, 60_000);

  afterAll(async () => {
    await app.close();
    if (previousHome === undefined) delete process.env.SCENEWRIGHT_HOME;
    else process.env.SCENEWRIGHT_HOME = previousHome;
    cleanupTempDirs();
  });

  it('rejects text overlays that break the 40-character and two-per-scene rules', async () => {
    const tooLong = await app.inject({ method: 'PUT', url: `/videos/${videoId}/text-overlays`, payload: { '0': [{ text: 'x'.repeat(41), style: 'date' }] } });
    expect(tooLong.statusCode).toBe(400);
    const tooMany = await app.inject({
      method: 'PUT',
      url: `/videos/${videoId}/text-overlays`,
      payload: { '0': [1, 2, 3].map((n) => ({ text: `item ${n}`, style: 'stat' })) },
    });
    expect(tooMany.statusCode).toBe(400);
    const unknownScene = await app.inject({ method: 'PUT', url: `/videos/${videoId}/text-overlays`, payload: { '7': [{ text: 'x', style: 'name' }] } });
    expect(unknownScene.statusCode).toBe(400);
  });

  it('builds the film with narration cuts, music, overlays and subtitles', async () => {
    json(
      await app.inject({ method: 'PUT', url: `/videos/${videoId}/text-overlays`, payload: { '0': [{ text: 'Ngày 22 tháng 2, 2026', style: 'date' }] } }),
      200,
    );
    const music = await makeTone(join(media, 'music.wav'), 1.5, 220, 44100);

    const response = await app.inject({
      method: 'POST',
      url: `/videos/${videoId}/film`,
      payload: { music: { path: music, volume: 0.3, fade_in_s: 0.3, fade_out_s: 0.5 }, subtitles: { style: 'clean_white' } },
    });
    const film = json<{
      output: string;
      duration: number;
      width: number;
      height: number;
      scenes: { scene_id: string; narration_duration: number | null; cut_duration: number; start: number; overlays: number }[];
      subtitles: { srt: string; vtt: string; burned: boolean };
    }>(response, 200);

    // Scene 0: 1.5s narration + 0.5s buffer = 2.0s. Scene 1: 2.2 + 0.5 = 2.7s.
    // They form one CONTINUATION chain, so a 0.5s cross-dissolve overlaps them.
    expect(film.scenes.map((s) => s.narration_duration)).toEqual([expect.closeTo(1.5, 1), expect.closeTo(2.2, 1)]);
    expect(film.scenes[0]?.cut_duration).toBeCloseTo(2.0, 1);
    expect(film.scenes[1]?.cut_duration).toBeCloseTo(2.7, 1);
    expect(film.scenes[1]?.start).toBeCloseTo(1.5, 1);
    expect(film.scenes[0]?.overlays).toBe(1);
    expect(existsSync(film.output)).toBe(true);

    const info = await probeMedia(film.output);
    expect(info.duration).toBeGreaterThan(4.0);
    expect(info.duration).toBeLessThan(4.45);
    expect(info.video).toMatchObject({ codec: 'h264', width: 640, height: 360 });
    expect(info.audio).toMatchObject({ codec: 'aac', sampleRate: 48000, channels: 2 });

    // ffprobe directly: exactly one video and one audio stream.
    const streams = await runProcess('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type', '-of', 'csv=p=0', film.output]);
    expect(streams.stdout.trim().split('\n').sort()).toEqual(['audio', 'video']);

    // Audio is audible (narration + effects + music), not silence.
    const volume = await runProcess('ffmpeg', ['-hide_banner', '-i', film.output, '-af', 'volumedetect', '-f', 'null', '-']);
    const mean = Number(/mean_volume: (-?[\d.]+) dB/.exec(volume.stderr)?.[1]);
    expect(mean).toBeGreaterThan(-40);

    // Subtitles were written and burned.
    expect(film.subtitles.burned).toBe(true);
    const srt = readFileSync(film.subtitles.srt, 'utf8');
    expect(srt).toContain('00:00:00,000 --> ');
    expect(srt).toContain('He climbs the stairs to light the lamp.');
    expect(readFileSync(film.subtitles.vtt, 'utf8').startsWith('WEBVTT')).toBe(true);

    // Burned pixels: at t=1.0 the cyan date overlay sits left-aligned at 25%
    // height, over testsrc's black bar, and the white subtitle sits on the
    // colour gradient near the bottom. Compare with the source frame (1s head skip).
    const work = tempDir('sw-film-frames-');
    const finalFrame = await frameAt(film.output, 1.0, join(work, 'final.png'));
    const sourceFrame = await frameAt(join(media, 'a.mp4'), 2.0, join(work, 'source.png'));
    const overlayBand = { left: 0, top: 85, width: 75, height: 25 };
    const subtitleBand = { left: 120, top: 275, width: 400, height: 55 };
    expect((await countPixels(finalFrame, overlayBand, isCyan)) - (await countPixels(sourceFrame, overlayBand, isCyan))).toBeGreaterThan(40);
    expect((await countPixels(finalFrame, subtitleBand, isWhite)) - (await countPixels(sourceFrame, subtitleBand, isWhite))).toBeGreaterThan(100);

    // The video row now points at the film.
    const video = json<{ horizontal_url: string; duration: number }>(await app.inject({ method: 'GET', url: `/videos/${videoId}` }), 200);
    expect(video.horizontal_url).toBe(film.output);
    expect(video.duration).toBeCloseTo(info.duration, 2);
  }, 120_000);

  it('keeps full clip length without narration and hard-cuts when crossfades are off', async () => {
    const response = await app.inject({
      method: 'POST',
      url: `/videos/${videoId}/film`,
      payload: { fit_narration: false, crossfade_chains: false, text_overlays: false },
    });
    const film = json<{ duration: number; scenes: { cut_duration: number }[] }>(response, 200);
    // 4s clips minus the 1s head skip, concatenated: 6s.
    expect(film.scenes.map((s) => s.cut_duration)).toEqual([expect.closeTo(3, 1), expect.closeTo(3, 1)]);
    expect(film.duration).toBeGreaterThan(5.8);
    expect(film.duration).toBeLessThan(6.3);
  }, 120_000);

  it('reports scenes without a local clip instead of rendering', async () => {
    json(await app.inject({ method: 'POST', url: `/videos/${videoId}/scenes`, payload: { prompt: 'No clip yet' } }), 201);
    const response = await app.inject({ method: 'POST', url: `/videos/${videoId}/film`, payload: {} });
    expect(response.statusCode).toBe(409);
    expect(JSON.parse(response.body)).toMatchObject({ details: { missing_display_orders: [2] } });
  });
});
