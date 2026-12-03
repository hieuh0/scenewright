import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Database } from 'better-sqlite3';
import { FilmRequestSchema } from '@scenewright/shared';
import type { FilmRequest, Scene, SubtitleStyle } from '@scenewright/shared';
import { sceneFileName } from '../config/paths.js';
import { HttpError } from '../http/errors.js';
import { probeMedia } from '../media/ffmpeg.js';
import { renderTextLayer } from '../media/text-layer.js';
import { slugify } from '../prompts/slugify.js';
import { updateVideo } from '../repositories/video-repository.js';
import {
  addMusicBed,
  burnLayers,
  computeCut,
  concatClips,
  crossfadeClips,
  groupChainSegments,
  prepareSceneClip,
  type FrameSize,
  type Layer,
} from './clip-ops.js';
import { buildCues, subtitleLines, toSrt, toVtt, type SubtitleCue } from './subtitles.js';
import { loadOverlays, overlayLines, overlayWindow } from './text-overlays.js';
import { existingNarration, loadVideoWorkspace, requireFile, sceneClipPath, type VideoWorkspace } from './workspace.js';

export interface FilmScene {
  scene_id: string;
  display_order: number;
  source: string;
  narration: string | null;
  narration_duration: number | null;
  cut_duration: number;
  /** Start of the scene in the final film, after crossfades. */
  start: number;
  overlays: number;
}

export interface FilmResult {
  video_id: string;
  output: string;
  duration: number;
  width: number;
  height: number;
  orientation: string;
  scenes: FilmScene[];
  subtitles: { srt: string; vtt: string; burned: boolean } | null;
  music: string | null;
}

/** Cues to SRT/VTT files next to the film; returns their paths. */
async function writeSubtitleFiles(base: string, cues: readonly SubtitleCue[]): Promise<{ srt: string; vtt: string }> {
  const srt = `${base}.srt`;
  const vtt = `${base}.vtt`;
  await writeFile(srt, toSrt(cues), 'utf8');
  await writeFile(vtt, toVtt(cues), 'utf8');
  return { srt, vtt };
}

async function burnSubtitles(input: string, output: string, cues: readonly SubtitleCue[], style: SubtitleStyle, frame: FrameSize, workDir: string): Promise<void> {
  const layers: Layer[] = [];
  for (const cue of cues) {
    const png = join(workDir, `subtitle_${String(cue.index).padStart(4, '0')}.png`);
    await renderTextLayer(frame.width, frame.height, subtitleLines(cue, style, frame), png);
    layers.push({ png, start: cue.start, end: cue.end });
  }
  await burnLayers(input, layers, output);
}

interface PreparedScene {
  scene: Scene;
  clip: string;
  trimmed: string;
  narration: string | null;
  narrationDuration: number | null;
  cut: number;
  overlays: number;
}

/**
 * Build the final film of a video from its scenes' local clips: trim to
 * narration, mix narration over the clip's sound, burn text overlays,
 * cross-dissolve chains, concatenate, lay music under it and burn subtitles.
 */
export async function buildFilm(db: Database, videoId: string, rawOptions: FilmRequest): Promise<FilmResult> {
  const options = FilmRequestSchema.parse(rawOptions);
  const workspace: VideoWorkspace = loadVideoWorkspace(db, videoId, options.orientation);
  const { scenes, videoDir } = workspace;
  if (scenes.length === 0) throw new HttpError(409, 'Video has no scenes');

  const clips = scenes.map((scene) => ({ scene, clip: sceneClipPath(workspace, scene) }));
  const missing = clips.filter((entry) => entry.clip === null).map((entry) => entry.scene.display_order);
  if (missing.length > 0) {
    throw new HttpError(409, `No local ${workspace.orientation.toLowerCase()} clip for scene(s) ${missing.join(', ')}`, {
      missing_display_orders: missing,
    });
  }
  const music = options.music ? requireFile(options.music.path, 'Music file') : null;
  const overlays = options.text_overlays ? await loadOverlays(videoDir) : null;

  const trimmedDir = join(videoDir, 'trimmed');
  const workDir = join(videoDir, 'work');
  await rm(workDir, { recursive: true, force: true });
  await mkdir(trimmedDir, { recursive: true });
  await mkdir(workDir, { recursive: true });

  try {
    const firstProbe = await probeMedia(clips[0]?.clip ?? '');
    if (!firstProbe.video) throw new HttpError(409, `Scene ${scenes[0]?.display_order} clip has no video stream`);
    // Match the first clip's resolution: never downscale.
    const frame: FrameSize = { width: firstProbe.video.width, height: firstProbe.video.height };

    const prepared: PreparedScene[] = [];
    for (const { scene, clip } of clips) {
      if (!clip) continue;
      const info = await probeMedia(clip);
      const narration = options.fit_narration ? existingNarration(workspace, scene) : null;
      const narrationDuration = narration ? (await probeMedia(narration)).duration : null;
      const cut = computeCut(info.duration, options.skip_head_s, narrationDuration, options.buffer_s);
      const trimmed = join(trimmedDir, sceneFileName(scene.display_order, scene.id, 'mp4'));
      await prepareSceneClip({
        input: clip,
        output: trimmed,
        size: frame,
        fps: options.fps,
        skipHead: options.skip_head_s,
        duration: cut,
        hasAudio: info.audio !== null,
        ...(narration
          ? { narration: { path: narration, sfxVolume: options.sfx_volume, narrationVolume: options.narration_volume } }
          : {}),
      });

      const items = overlays?.[String(scene.display_order)] ?? [];
      if (items.length > 0) {
        const png = join(workDir, `overlay_${scene.display_order}.png`);
        await renderTextLayer(frame.width, frame.height, overlayLines(items, scene.display_order, frame), png);
        const burned = join(workDir, `overlay_${scene.display_order}.mp4`);
        await burnLayers(trimmed, [{ png, ...overlayWindow(cut) }], burned);
        await rename(burned, trimmed);
      }
      const actual = (await probeMedia(trimmed)).duration;
      prepared.push({ scene, clip, trimmed, narration, narrationDuration, cut: actual, overlays: items.length });
    }

    // Chains of CONTINUATION scenes cross-dissolve; everything else hard-cuts.
    const parts: string[] = [];
    const starts = new Map<string, number>();
    let timeline = 0;
    for (const [segmentIndex, segment] of groupChainSegments(prepared.map((p) => p.scene)).entries()) {
      const members = segment.map((index) => prepared[index]).filter((p): p is PreparedScene => p !== undefined);
      if (members.length > 1 && options.crossfade_chains) {
        const output = join(workDir, `chain_${String(segmentIndex).padStart(3, '0')}.mp4`);
        const offsets = await crossfadeClips(members.map((m) => m.trimmed), members.map((m) => m.cut), options.crossfade_s, output);
        members.forEach((member, i) => starts.set(member.scene.id, timeline + (offsets[i] ?? 0)));
        parts.push(output);
        timeline += (await probeMedia(output)).duration;
      } else {
        for (const member of members) {
          starts.set(member.scene.id, timeline);
          parts.push(member.trimmed);
          timeline += member.cut;
        }
      }
    }

    const slug = slugify(workspace.video.title) || 'video';
    const cut = join(workDir, `${slug}_narrator_cut.mp4`);
    await concatClips(parts, cut);
    let current = cut;

    if (music && options.music) {
      const withMusic = join(workDir, `${slug}_music.mp4`);
      await addMusicBed(current, music, withMusic, {
        volume: options.music.volume,
        fadeIn: options.music.fade_in_s,
        fadeOut: options.music.fade_out_s,
      });
      current = withMusic;
    }

    const cues = buildCues(
      prepared.map((p) => ({ start: starts.get(p.scene.id) ?? 0, duration: p.cut, text: p.scene.narrator_text })),
      options.buffer_s,
    );
    let subtitles: FilmResult['subtitles'] = null;
    if (cues.length > 0) {
      const files = await writeSubtitleFiles(join(videoDir, `${slug}_subtitles`), cues);
      let burned = false;
      if (options.subtitles) {
        const withSubs = join(workDir, `${slug}_subtitled.mp4`);
        await burnSubtitles(current, withSubs, cues, options.subtitles.style, frame, workDir);
        current = withSubs;
        burned = true;
      }
      subtitles = { ...files, burned };
    }

    const output = join(videoDir, `${slug}_final.mp4`);
    await rename(current, output);
    const final = await probeMedia(output);
    const urlField = workspace.orientation === 'VERTICAL' ? 'vertical_url' : 'horizontal_url';
    updateVideo(db, workspace.video.id, {
      [urlField]: output,
      duration: final.duration,
      resolution: `${frame.width}x${frame.height}`,
    });

    return {
      video_id: workspace.video.id,
      output,
      duration: final.duration,
      width: final.video?.width ?? frame.width,
      height: final.video?.height ?? frame.height,
      orientation: workspace.orientation,
      scenes: prepared.map((p) => ({
        scene_id: p.scene.id,
        display_order: p.scene.display_order,
        source: p.clip,
        narration: p.narration,
        narration_duration: p.narrationDuration,
        cut_duration: p.cut,
        start: starts.get(p.scene.id) ?? 0,
        overlays: p.overlays,
      })),
      subtitles,
      music,
    };
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
}

/** Write SRT and VTT for a video from its scene durations, without rendering anything. */
export async function writeVideoSubtitles(
  db: Database,
  videoId: string,
  options: { orientation?: 'VERTICAL' | 'HORIZONTAL'; buffer_s: number; default_scene_duration_s: number },
): Promise<{ srt: string; vtt: string; cues: number }> {
  const workspace = loadVideoWorkspace(db, videoId, options.orientation);
  let start = 0;
  const timed = workspace.scenes.map((scene) => {
    const duration = scene.duration ?? options.default_scene_duration_s;
    const entry = { start, duration, text: scene.narrator_text };
    start += duration;
    return entry;
  });
  const cues = buildCues(timed, options.buffer_s);
  await mkdir(workspace.videoDir, { recursive: true });
  const slug = slugify(workspace.video.title) || 'video';
  const files = await writeSubtitleFiles(join(workspace.videoDir, `${slug}_subtitles`), cues);
  return { ...files, cues: cues.length };
}
