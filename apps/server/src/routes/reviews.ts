import { z } from 'zod';
import { CliProviderSchema, ReviewRequestSchema, ReviewSubmitSchema, RolesUpdateSchema } from '@scenewright/shared';
import type { CliRole, RoleEntry } from '@scenewright/shared';
import { HttpError, notFound, parseInput } from '../http/errors.js';
import { idParam } from '../http/params.js';
import { withServiceErrors } from '../http/service-errors.js';
import { Semaphore } from '../media/semaphore.js';
import { getScene } from '../repositories/scene-repository.js';
import {
  currentRoles,
  PROVIDER_BINARIES,
  PROVIDER_EFFORTS,
  ProviderCatalog,
  resolveRole,
  RoleConfigError,
  ROLES,
  saveRoles,
  validateRoleEntry,
} from '../review/cli-providers.js';
import { CliProviderError } from '../review/cli-runner.js';
import { ReviewAnswerError } from '../review/review-scoring.js';
import { VideoReviewer } from '../review/video-reviewer.js';
import { loadVideoWorkspace, sceneClipPath } from '../post-production/workspace.js';
import type { RouteModule } from './route-module.js';

const ProviderParamsSchema = z.object({ provider: CliProviderSchema });
// No query: a forced refresh is POST /cli-providers/:provider/models/refresh.
const ModelsQuerySchema = z.strictObject({});
const REVIEW_ERRORS = [
  { type: CliProviderError, status: 502 },
  { type: ReviewAnswerError, status: 502 },
];

/** AI video review (CLI providers or hand scoring) and the per-role provider config. */
export const reviewRoutes: RouteModule = (app) => {
  const reviewer = new VideoReviewer();
  const catalog = new ProviderCatalog();
  // One review at a time: each spawns an AI CLI per scene.
  const reviewSlot = new Semaphore(1);

  app.get('/cli-providers/roles', async () => ({
    roles: currentRoles(app.db),
    known_roles: ROLES,
    providers: await Promise.all(
      CliProviderSchema.options.map(async (provider) => {
        const binary = PROVIDER_BINARIES[provider];
        return { provider, binary, installed: binary === null ? true : await catalog.hasBinary(binary), efforts: PROVIDER_EFFORTS[provider] };
      }),
    ),
  }));

  app.patch('/cli-providers/roles', async (request) => {
    const { roles } = parseInput(RolesUpdateSchema, request.body);
    const validated: Partial<Record<CliRole, RoleEntry>> = {};
    for (const [role, entry] of Object.entries(roles) as [CliRole, RoleEntry][]) {
      try {
        validated[role] = await validateRoleEntry(role, entry, catalog);
      } catch (error) {
        if (error instanceof RoleConfigError) throw new HttpError(400, error.message);
        throw error;
      }
    }
    return { roles: saveRoles(app.db, validated) };
  });

  /** Cached model list. A GET is open to any page, so it never forces a new process. */
  app.get('/cli-providers/:provider/models', async (request) => {
    const { provider } = parseInput(ProviderParamsSchema, request.params);
    parseInput(ModelsQuerySchema, request.query);
    return { provider, models: await catalog.listModels(provider) };
  });

  /**
   * Re-read a CLI's models now. A POST, so the cross-origin write guard
   * refuses it from other sites; the catalog rate-limits it per provider.
   */
  app.post('/cli-providers/:provider/models/refresh', async (request) => {
    const { provider } = parseInput(ProviderParamsSchema, request.params);
    return { provider, models: await catalog.refreshModels(provider) };
  });

  app.post('/videos/:id/review', async (request) => {
    const videoId = idParam(request.params);
    const input = parseInput(ReviewRequestSchema, request.body);
    return reviewSlot.run(() => withServiceErrors(() => reviewer.reviewVideo(app.db, videoId, input), REVIEW_ERRORS));
  });

  app.post('/scenes/:id/review', async (request) => {
    const scene = getScene(app.db, idParam(request.params));
    if (!scene) throw notFound('Scene');
    const input = parseInput(ReviewRequestSchema.omit({ scene_ids: true }), request.body);
    const workspace = loadVideoWorkspace(app.db, scene.video_id, input.orientation);
    const clip = sceneClipPath(workspace, scene);
    if (!clip) throw new HttpError(409, `Scene has no local ${workspace.orientation.toLowerCase()} clip`);
    const role = resolveRole(app.db, 'video_review');
    if (role.provider === 'manual') throw new HttpError(409, "video_review is set to 'manual': use review-sheets and review-submit");
    return reviewSlot.run(() => withServiceErrors(() => reviewer.reviewScene(scene, clip, input.mode, role), REVIEW_ERRORS));
  });

  app.post('/videos/:id/review-sheets', async (request) => {
    const videoId = idParam(request.params);
    const input = parseInput(ReviewRequestSchema, request.body);
    return withServiceErrors(() => reviewer.prepareSheets(app.db, videoId, input));
  });

  app.post('/videos/:id/review-submit', async (request) => {
    const videoId = idParam(request.params);
    const input = parseInput(ReviewSubmitSchema, request.body);
    return withServiceErrors(() => Promise.resolve(reviewer.submitScores(app.db, videoId, input)), REVIEW_ERRORS);
  });
};
