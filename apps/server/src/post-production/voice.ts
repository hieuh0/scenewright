import { randomUUID } from 'node:crypto';
import { copyFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import type { Database } from 'better-sqlite3';
import {
  NarrateVideoSchema,
  TtsGenerateSchema,
  VoiceTemplateCreateSchema,
  VoiceTemplateImportSchema,
  VoiceTemplateSchema,
} from '@scenewright/shared';
import type { NarrateVideo, TtsGenerate, VoiceTemplate, VoiceTemplateCreate, VoiceTemplateImport } from '@scenewright/shared';
import { outputRoot, voiceTemplatesDir } from '../config/paths.js';
import { HttpError, notFound } from '../http/errors.js';
import { probeMedia } from '../media/ffmpeg.js';
import type { TtsEngine, VoiceOptions } from './tts.js';
import { existingNarration, loadVideoWorkspace, narrationPath, requireFile } from './workspace.js';

/** Voice templates: a reference WAV plus its transcript, reused for consistent narration. */
export class VoiceTemplateStore {
  constructor(readonly dir: string = voiceTemplatesDir()) {}

  private get metaFile(): string {
    return join(this.dir, 'templates.json');
  }

  async list(): Promise<VoiceTemplate[]> {
    let raw: string;
    try {
      raw = await readFile(this.metaFile, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw error;
    }
    const parsed = VoiceTemplateSchema.array().safeParse(Object.values(JSON.parse(raw) as Record<string, unknown>));
    if (!parsed.success) throw new Error(`Voice template index is invalid: ${this.metaFile}`);
    return parsed.data;
  }

  async get(name: string): Promise<VoiceTemplate | undefined> {
    return (await this.list()).find((template) => template.name === name);
  }

  async save(template: VoiceTemplate): Promise<void> {
    const all = new Map((await this.list()).map((t) => [t.name, t]));
    all.set(template.name, template);
    await mkdir(this.dir, { recursive: true });
    await writeFile(this.metaFile, `${JSON.stringify(Object.fromEntries(all), null, 2)}\n`, 'utf8');
  }

  async remove(name: string): Promise<boolean> {
    const all = new Map((await this.list()).map((t) => [t.name, t]));
    const template = all.get(name);
    if (!template) return false;
    // Only delete audio this store owns; an imported file outside it is left alone.
    if (this.owns(template.audio_path)) await rm(template.audio_path, { force: true });
    all.delete(name);
    await writeFile(this.metaFile, `${JSON.stringify(Object.fromEntries(all), null, 2)}\n`, 'utf8');
    return true;
  }

  wavPath(name: string): string {
    return join(this.dir, `${name}.wav`);
  }

  owns(path: string): boolean {
    return resolve(path).startsWith(resolve(this.dir) + sep);
  }
}

async function durationOf(path: string): Promise<number | null> {
  try {
    return (await probeMedia(path)).duration;
  } catch {
    return null;
  }
}

export class VoiceService {
  constructor(
    private readonly engine: TtsEngine,
    readonly templates: VoiceTemplateStore = new VoiceTemplateStore(),
  ) {}

  /**
   * Reference audio for cloning must be a template or a file under the
   * Scenewright output tree, so a request cannot point the TTS process at
   * arbitrary files on disk.
   */
  private checkRefAudio(path: string): string {
    const resolved = requireFile(path, 'Reference audio');
    const allowed = [this.templates.dir, outputRoot()].map((dir) => resolve(dir) + sep);
    if (!allowed.some((dir) => resolved.startsWith(dir))) {
      throw new HttpError(400, 'ref_audio must be a voice template or a file under the Scenewright output directory');
    }
    return resolved;
  }

  /** Template, then explicit reference, then a transcript looked up from templates. */
  private async voiceFor(input: { template?: string | undefined; instruct?: string | undefined; ref_audio?: string | undefined; ref_text?: string | undefined; speed: number }, fallback: { instruct?: string | null; refAudio?: string | null } = {}): Promise<VoiceOptions> {
    const instruct = input.instruct ?? fallback.instruct ?? undefined;
    if (input.template) {
      const template = await this.templates.get(input.template);
      if (!template) throw new HttpError(404, `Voice template '${input.template}' not found`);
      return { instruct, refAudio: template.audio_path, refText: template.text, speed: input.speed };
    }
    const refAudioRaw = input.ref_audio ?? fallback.refAudio ?? undefined;
    if (!refAudioRaw) return { instruct, speed: input.speed };
    const refAudio = this.checkRefAudio(refAudioRaw);
    let refText = input.ref_text;
    if (!refText) refText = (await this.templates.list()).find((t) => resolve(t.audio_path) === refAudio)?.text;
    return { instruct, refAudio, refText, speed: input.speed };
  }

  async generate(raw: TtsGenerate): Promise<{ audio_path: string; duration: number | null }> {
    const input = TtsGenerateSchema.parse(raw);
    const voice = await this.voiceFor(input);
    const output = join(outputRoot(), '_shared', 'tts', `${randomUUID()}.wav`);
    const { path, duration } = await this.engine.speak(input.text, output, voice);
    return { audio_path: path, duration };
  }

  async createTemplate(raw: VoiceTemplateCreate): Promise<VoiceTemplate> {
    const input = VoiceTemplateCreateSchema.parse(raw);
    const output = this.templates.wavPath(input.name);
    const { path, duration } = await this.engine.speak(input.text, output, { instruct: input.instruct, speed: input.speed });
    const template: VoiceTemplate = {
      name: input.name,
      audio_path: path,
      text: input.text,
      instruct: input.instruct ?? null,
      duration: duration ?? (await durationOf(path)),
      source: 'generated',
    };
    await this.templates.save(template);
    return template;
  }

  /** Register an existing recording as a template; copies it into the template directory. */
  async importTemplate(raw: VoiceTemplateImport): Promise<VoiceTemplate> {
    const input = VoiceTemplateImportSchema.parse(raw);
    const source = requireFile(input.audio_path, 'Audio file');
    const probe = await probeMedia(source).catch(() => null);
    if (!probe?.audio) throw new HttpError(400, `Not an audio file: ${input.audio_path}`);
    const target = this.templates.wavPath(input.name);
    await mkdir(this.templates.dir, { recursive: true });
    if (resolve(source) !== resolve(target)) await copyFile(source, target);
    const text = input.ref_text ?? (await this.engine.transcribe(target));
    const template: VoiceTemplate = {
      name: input.name,
      audio_path: target,
      text,
      instruct: input.instruct ?? null,
      duration: probe.duration,
      source: 'imported',
    };
    await this.templates.save(template);
    return template;
  }

  /** Narration WAVs for every scene with narrator_text; existing WAVs are kept. */
  async narrateVideo(db: Database, videoId: string, raw: NarrateVideo) {
    const input = NarrateVideoSchema.parse(raw);
    const workspace = loadVideoWorkspace(db, videoId);
    const lo = input.from_scene ?? 0;
    const hi = input.to_scene ?? Number.POSITIVE_INFINITY;
    const scenes = workspace.scenes.filter((s) => s.display_order >= lo && s.display_order <= hi);
    if (scenes.length === 0) throw notFound('Scenes in range');
    const voice = await this.voiceFor(input, {
      instruct: workspace.project.narrator_voice,
      refAudio: workspace.project.narrator_ref_audio,
    });

    const pending = scenes.filter((s) => s.narrator_text && !existingNarration(workspace, s));
    const results = new Map(
      (await this.engine.speakBatch(
        pending.map((s) => ({ id: s.id, text: s.narrator_text ?? '', output: narrationPath(workspace, s) })),
        voice,
      )).map((r) => [r.id, r]),
    );

    const report = await Promise.all(
      scenes.map(async (scene) => {
        const base = { scene_id: scene.id, display_order: scene.display_order, narrator_text: scene.narrator_text };
        if (!scene.narrator_text) return { ...base, status: 'SKIPPED', audio_path: null, duration: null, error: null };
        const result = results.get(scene.id);
        if (!result) {
          const path = narrationPath(workspace, scene);
          return { ...base, status: 'COMPLETED', audio_path: path, duration: await durationOf(path), error: null };
        }
        return result.ok
          ? { ...base, status: 'COMPLETED', audio_path: result.path ?? null, duration: result.duration ?? null, error: null }
          : { ...base, status: 'FAILED', audio_path: null, duration: null, error: result.error ?? 'unknown error' };
      }),
    );
    return {
      video_id: videoId,
      scenes: report,
      scenes_narrated: report.filter((r) => r.status === 'COMPLETED').length,
      scenes_skipped: report.filter((r) => r.status === 'SKIPPED').length,
      scenes_failed: report.filter((r) => r.status === 'FAILED').length,
    };
  }
}
