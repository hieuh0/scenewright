import { z } from 'zod';
import {
  FilmRequestSchema,
  NarrateVideoSchema,
  SubtitleRequestSchema,
  TextOverlayMapSchema,
  TtsGenerateSchema,
  VoiceTemplateCreateSchema,
  VoiceTemplateImportSchema,
  VoiceTemplateNameSchema,
} from '@scenewright/shared';
import { HttpError, notFound, parseInput } from '../http/errors.js';
import { idParam } from '../http/params.js';
import { withServiceErrors, type ErrorMapping } from '../http/service-errors.js';
import { Semaphore } from '../media/semaphore.js';
import { buildFilm, writeVideoSubtitles } from '../post-production/film.js';
import { loadOverlays, saveOverlays } from '../post-production/text-overlays.js';
import { TtsEngine, TtsFailedError, TtsUnavailableError } from '../post-production/tts.js';
import { VoiceService } from '../post-production/voice.js';
import { loadVideoWorkspace } from '../post-production/workspace.js';
import type { RouteModule } from './route-module.js';

const TTS_ERRORS: readonly ErrorMapping[] = [
  { type: TtsUnavailableError, status: 503 },
  { type: TtsFailedError, status: 502 },
];

const TemplateParamsSchema = z.object({ name: VoiceTemplateNameSchema });

/** Final film assembly, text overlays, subtitles, narration and voice templates. */
export const postProductionRoutes: RouteModule = (app) => {
  const voices = new VoiceService(new TtsEngine());
  // Flow Kit allowed two concurrent TTS model loads; renders run one at a time.
  const ttsSlots = new Semaphore(2);
  const renderSlot = new Semaphore(1);

  app.get('/videos/:id/text-overlays', async (request) => {
    const workspace = loadVideoWorkspace(app.db, idParam(request.params));
    return (await loadOverlays(workspace.videoDir)) ?? {};
  });

  app.put('/videos/:id/text-overlays', async (request) => {
    const workspace = loadVideoWorkspace(app.db, idParam(request.params));
    const overlays = parseInput(TextOverlayMapSchema, request.body);
    const orders = new Set(workspace.scenes.map((s) => String(s.display_order)));
    const unknown = Object.keys(overlays).filter((key) => !orders.has(key));
    if (unknown.length > 0) {
      throw new HttpError(400, 'Overlay keys must be display_order values of this video', { unknown_display_orders: unknown });
    }
    const file = await saveOverlays(workspace.videoDir, overlays);
    return { file, scenes: Object.keys(overlays).length, items: Object.values(overlays).flat().length };
  });

  app.post('/videos/:id/subtitles', async (request) => {
    const videoId = idParam(request.params);
    const input = parseInput(SubtitleRequestSchema, request.body);
    return writeVideoSubtitles(app.db, videoId, input);
  });

  app.post('/videos/:id/film', async (request) => {
    const videoId = idParam(request.params);
    const input = parseInput(FilmRequestSchema, request.body);
    return renderSlot.run(() => withServiceErrors(() => buildFilm(app.db, videoId, input)));
  });

  app.post('/tts/generate', async (request) => {
    const input = parseInput(TtsGenerateSchema, request.body);
    return ttsSlots.run(() => withServiceErrors(() => voices.generate(input), TTS_ERRORS));
  });

  app.post('/videos/:id/narrate', async (request) => {
    const videoId = idParam(request.params);
    const input = parseInput(NarrateVideoSchema, request.body);
    return ttsSlots.run(() => withServiceErrors(() => voices.narrateVideo(app.db, videoId, input), TTS_ERRORS));
  });

  app.get('/tts/templates', () => voices.templates.list());

  app.post('/tts/templates', async (request, reply) => {
    const input = parseInput(VoiceTemplateCreateSchema, request.body);
    const template = await ttsSlots.run(() => withServiceErrors(() => voices.createTemplate(input), TTS_ERRORS));
    return reply.code(201).send(template);
  });

  app.post('/tts/templates/import', async (request, reply) => {
    const input = parseInput(VoiceTemplateImportSchema, request.body);
    const template = await withServiceErrors(() => voices.importTemplate(input), TTS_ERRORS);
    return reply.code(201).send(template);
  });

  app.get('/tts/templates/:name', async (request) => {
    const { name } = parseInput(TemplateParamsSchema, request.params);
    const template = await voices.templates.get(name);
    if (!template) throw notFound('Voice template');
    return template;
  });

  app.delete('/tts/templates/:name', async (request) => {
    const { name } = parseInput(TemplateParamsSchema, request.params);
    if (!(await voices.templates.remove(name))) throw notFound('Voice template');
    return { ok: true };
  });
};
