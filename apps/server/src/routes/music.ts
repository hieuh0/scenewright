import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import {
  MusicClipActionSchema,
  MusicDownloadSchema,
  MusicExtendSchema,
  MusicGenerateSchema,
  MusicLyricsSchema,
} from '@scenewright/shared';
import { musicSharedDir, scenewrightHome } from '../config/paths.js';
import { HttpError, notFound, parseInput } from '../http/errors.js';
import { withServiceErrors, type ErrorMapping } from '../http/service-errors.js';
import { clipFileName, SunoClient, SunoError, SunoTimeoutError, taskClips } from '../post-production/suno-client.js';
import { projectDirFor } from '../post-production/workspace.js';
import { getProject } from '../repositories/project-repository.js';
import type { RouteModule } from './route-module.js';

const SUNO_ERRORS: readonly ErrorMapping[] = [
  { type: SunoTimeoutError, status: 504 },
  { type: SunoError, status: 502 },
];

const TemplateIdSchema = z.object({ id: z.string().regex(/^[a-z0-9_-]{1,64}$/) });
const TaskParamsSchema = z.object({ taskId: z.string().regex(/^[A-Za-z0-9_-]{1,200}$/) });

interface SongTemplate {
  suno_tags?: string;
  example_lyrics?: string;
  lyrics_guidelines?: { tips?: string[] };
}

/** Song templates (JSON per genre) from `SONG_TEMPLATES_DIR`, default `~/.scenewright/song-templates`. */
function templatesDir(): string {
  return process.env.SONG_TEMPLATES_DIR || join(scenewrightHome(), 'song-templates');
}

async function readJson(path: string, what: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(path, 'utf8')) as unknown;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw notFound(what);
    throw error;
  }
}

async function loadTemplate(id: string): Promise<SongTemplate> {
  return (await readJson(join(templatesDir(), `${id}.json`), `Song template '${id}'`)) as SongTemplate;
}

/** Suno music generation: submit, poll, download, lyrics, extend, stems, credits. */
export const musicRoutes: RouteModule = (app) => {
  const suno = new SunoClient();
  const call = <T>(task: () => Promise<T>): Promise<T> => withServiceErrors(task, SUNO_ERRORS);
  const withOptionalPoll = async (taskId: string, poll: boolean) =>
    poll ? { task_id: taskId, task: await call(() => suno.pollTask(taskId)) } : { task_id: taskId };

  app.get('/music/templates', () => readJson(join(templatesDir(), 'index.json'), 'Song template index'));

  app.get('/music/templates/:id', (request) => loadTemplate(parseInput(TemplateIdSchema, request.params).id));

  app.post('/music/generate', async (request) => {
    const input = parseInput(MusicGenerateSchema, request.body);
    let { prompt, style } = input;
    if (input.template_id) {
      const template = await loadTemplate(input.template_id);
      style ||= template.suno_tags ?? '';
      prompt ||= template.example_lyrics ?? '';
    }
    if (!prompt) throw new HttpError(400, 'Provide prompt (lyrics or description) or template_id');
    const taskId = await call(() =>
      suno.generate({ prompt, style, title: input.title, instrumental: input.instrumental, model: input.model, customMode: input.custom_mode }),
    );
    return withOptionalPoll(taskId, input.poll);
  });

  app.post('/music/generate-lyrics', async (request) => {
    const input = parseInput(MusicLyricsSchema, request.body);
    let prompt = input.prompt;
    if (input.template_id) {
      const tips = (await loadTemplate(input.template_id)).lyrics_guidelines?.tips ?? [];
      if (tips.length > 0) prompt += `\n\nStyle guidelines: ${tips.join('; ')}`;
    }
    return withOptionalPoll(await call(() => suno.generateLyrics(prompt)), input.poll);
  });

  app.post('/music/extend', async (request) => {
    const input = parseInput(MusicExtendSchema, request.body);
    const taskId = await call(() =>
      suno.extend({
        audioId: input.audio_id,
        prompt: input.prompt,
        continueAt: input.continue_at,
        model: input.model,
        defaultParamFlag: input.default_param_flag,
      }),
    );
    return withOptionalPoll(taskId, input.poll);
  });

  app.post('/music/vocal-removal', async (request) => {
    const input = parseInput(MusicClipActionSchema, request.body);
    return withOptionalPoll(await call(() => suno.vocalRemoval(input.task_id, input.audio_id)), input.poll);
  });

  app.post('/music/convert-to-wav', async (request) => {
    const input = parseInput(MusicClipActionSchema, request.body);
    return withOptionalPoll(await call(() => suno.convertToWav(input.task_id, input.audio_id)), input.poll);
  });

  app.get('/music/tasks/:taskId', (request) => {
    const { taskId } = parseInput(TaskParamsSchema, request.params);
    return call(() => suno.getTask(taskId));
  });

  app.post('/music/tasks/:taskId/poll', (request) => {
    const { taskId } = parseInput(TaskParamsSchema, request.params);
    return call(() => suno.pollTask(taskId));
  });

  /** Save every clip of a finished task under the project's music dir (or the shared one). */
  app.post('/music/tasks/:taskId/download', async (request) => {
    const { taskId } = parseInput(TaskParamsSchema, request.params);
    const { project_id: projectId } = parseInput(MusicDownloadSchema, request.body);
    let outDir = musicSharedDir();
    if (projectId) {
      const project = getProject(app.db, projectId);
      if (!project) throw notFound('Project');
      outDir = join(projectDirFor(project), 'music');
    }
    const task = await call(() => suno.getTask(taskId));
    if (task.status !== 'SUCCESS') throw new HttpError(409, `Task not complete (status: ${String(task.status)})`);
    const clips = taskClips(task);
    if (clips.length === 0) throw new HttpError(409, 'No clips in task response');
    await mkdir(outDir, { recursive: true });
    const downloaded = [];
    for (const clip of clips) {
      const url = clip.audioUrl ?? clip.audio_url;
      if (!url) continue;
      const bytes = await call(() => suno.downloadAudio(url));
      const path = join(outDir, clipFileName(clip));
      await writeFile(path, bytes);
      downloaded.push({ clip_id: clip.id ?? null, title: clip.title ?? null, path, size_bytes: bytes.length, duration: clip.duration ?? null });
    }
    return { task_id: taskId, downloaded };
  });

  /** Suno calls back when a task finishes; logged only, polling is the source of truth. */
  app.post('/music/callback', (request) => {
    const body = (request.body ?? {}) as { code?: unknown; msg?: unknown; data?: { data?: unknown[] } };
    request.log.info({ code: body.code, msg: body.msg, clips: body.data?.data?.length ?? 0 }, 'suno callback');
    return { received: true };
  });

  app.get('/music/credits', () => call(() => suno.getCredits()));
};
