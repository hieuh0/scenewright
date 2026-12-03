import { mkdir, writeFile } from 'node:fs/promises';
import { extname, isAbsolute, join, resolve, sep } from 'node:path';
import { z } from 'zod';
import {
  BrandVideoSchema,
  ChannelNameSchema,
  SeoRequestSchema,
  ThumbnailComposeSchema,
  ThumbnailJobRequestSchema,
  YoutubeUploadSchema,
} from '@scenewright/shared';
import { outputRoot } from '../config/paths.js';
import { HttpError, notFound, parseInput } from '../http/errors.js';
import { idParam } from '../http/params.js';
import { withServiceErrors, type ErrorMapping } from '../http/service-errors.js';
import { Semaphore } from '../media/semaphore.js';
import { loadVideoWorkspace, requireFile } from '../post-production/workspace.js';
import { listProjectEntities } from '../repositories/entity-repository.js';
import { getProject } from '../repositories/project-repository.js';
import { getVideo, updateVideo } from '../repositories/video-repository.js';
import { resolveRole } from '../review/cli-providers.js';
import { CliProviderError, CliRunner } from '../review/cli-runner.js';
import { BrandAssetError, brandVideo, channelIcon } from '../publishing/brand.js';
import { autoSchedule, ChannelRulesSchema, loadChannelRules, loadUploadHistory } from '../publishing/channel-rules.js';
import { buildSeoMetadata, buildSeoPrompt, parseSeoDraft } from '../publishing/seo.js';
import { composeThumbnail, queueThumbnailJob } from '../publishing/thumbnail.js';
import { channelOAuthClient, channelStatus, googleYoutubeApi, UploadRejectedError, uploadVideo, YoutubeAuthError } from '../publishing/youtube.js';
import type { RouteModule } from './route-module.js';

const ChannelParamsSchema = z.object({ channel: ChannelNameSchema });
const ScheduleSchema = z.strictObject({ count: z.number().int().min(1).max(50).default(1), is_short: z.boolean().default(true) });

const PUBLISHING_ERRORS: readonly ErrorMapping[] = [
  { type: BrandAssetError, status: 400 },
  { type: CliProviderError, status: 502 },
  { type: YoutubeAuthError, status: 409 },
  { type: UploadRejectedError, status: 409 },
];

/**
 * An explicit output file must be an absolute path inside the media output
 * root with the expected extension, so a request can neither write anywhere
 * on disk nor smuggle an ffmpeg option (a value starting with "-").
 */
export function checkedOutputPath(path: string | undefined, extensions: readonly string[], root: string = outputRoot()): string | undefined {
  if (path === undefined) return undefined;
  if (!isAbsolute(path)) throw new HttpError(400, `output_path must be an absolute path: ${path}`);
  const full = resolve(path);
  const base = resolve(root);
  if (!full.startsWith(base.endsWith(sep) ? base : base + sep)) {
    throw new HttpError(400, `output_path must be inside the output folder ${base}`);
  }
  if (!extensions.includes(extname(full).toLowerCase())) {
    throw new HttpError(400, `output_path must end with ${extensions.join(' or ')}`);
  }
  return full;
}

/** Thumbnails, channel branding, SEO metadata and YouTube upload. */
export const publishingRoutes: RouteModule = (app) => {
  const cli = new CliRunner();
  const renderSlot = new Semaphore(1);
  const call = <T>(task: () => Promise<T>): Promise<T> => withServiceErrors(task, PUBLISHING_ERRORS);

  app.post('/projects/:id/thumbnail-jobs', (request, reply) => {
    const project = getProject(app.db, idParam(request.params));
    if (!project) throw notFound('Project');
    const input = parseInput(ThumbnailJobRequestSchema, request.body);
    const job = queueThumbnailJob(app.db, project, input);
    app.queue.kick();
    return reply.code(201).send(job);
  });

  app.post('/thumbnails/compose', async (request) => {
    const input = parseInput(ThumbnailComposeSchema, request.body);
    const outputPath = checkedOutputPath(input.output_path, ['.png']);
    const imagePath = requireFile(input.image_path, 'Image');
    let logoPath = input.logo_path ? requireFile(input.logo_path, 'Logo') : undefined;
    if (!logoPath && input.channel) {
      logoPath = channelIcon(input.channel) ?? undefined;
      if (!logoPath) throw new HttpError(400, `Channel '${input.channel}' has no ${input.channel}_icon.png`);
    }
    return call(() =>
      composeThumbnail({ ...input, image_path: imagePath, ...(logoPath ? { logo_path: logoPath } : {}), ...(outputPath ? { output_path: outputPath } : {}) }),
    );
  });

  app.post('/brand/video', async (request) => {
    const input = parseInput(BrandVideoSchema, request.body);
    const outputPath = checkedOutputPath(input.output_path, ['.mp4']);
    const videoPath = requireFile(input.video_path, 'Video');
    return renderSlot.run(() => call(() => brandVideo({ ...input, video_path: videoPath, ...(outputPath ? { output_path: outputPath } : {}) })));
  });

  app.post('/videos/:id/seo', async (request) => {
    const videoId = idParam(request.params);
    const input = parseInput(SeoRequestSchema, request.body);
    const workspace = loadVideoWorkspace(app.db, videoId);
    const rules = input.channel ? await loadChannelRules(input.channel) : ChannelRulesSchema.parse({});
    let draft = input.draft;
    let writer = 'request';
    if (!draft) {
      const role = resolveRole(app.db, 'seo_writer');
      if (role.provider === 'manual') throw new HttpError(400, "seo_writer is set to 'manual': include a draft in the request");
      const prompt = buildSeoPrompt({
        project: workspace.project,
        video: workspace.video,
        scenes: workspace.scenes,
        entities: listProjectEntities(app.db, workspace.project.id).map((e) => e.name),
        rules,
        language: input.language ?? workspace.project.language,
        niche: input.niche,
      });
      draft = await call(async () => parseSeoDraft(await cli.run(role, { prompt })));
      writer = role.provider;
    }
    const metadata = buildSeoMetadata(draft, { project: workspace.project, scenes: workspace.scenes, rules, channelName: input.channel });
    await mkdir(workspace.videoDir, { recursive: true });
    const file = join(workspace.videoDir, 'youtube_seo.json');
    await writeFile(file, `${JSON.stringify({ draft, metadata }, null, 2)}\n`, 'utf8');
    return { ...metadata, written_by: writer, file };
  });

  app.get('/youtube/channels/:channel', async (request) => {
    const { channel } = parseInput(ChannelParamsSchema, request.params);
    return { ...channelStatus(channel), rules: await loadChannelRules(channel) };
  });

  app.post('/youtube/channels/:channel/schedule', async (request) => {
    const { channel } = parseInput(ChannelParamsSchema, request.params);
    const input = parseInput(ScheduleSchema, request.body);
    const slots = autoSchedule(await loadChannelRules(channel), await loadUploadHistory(channel), input.count, input.is_short);
    return { channel, slots };
  });

  app.post('/youtube/channels/:channel/upload', async (request) => {
    const { channel } = parseInput(ChannelParamsSchema, request.params);
    const input = parseInput(YoutubeUploadSchema, request.body);
    if (input.video_id && !getVideo(app.db, input.video_id)) throw notFound('Video');
    const result = await call(async () => uploadVideo(channel, input, googleYoutubeApi(await channelOAuthClient(channel))));
    if (input.video_id) {
      updateVideo(app.db, input.video_id, { youtube_id: result.youtube_id, privacy: result.privacy_status, tags: result.tags.join(', ') });
    }
    return result;
  });
};
