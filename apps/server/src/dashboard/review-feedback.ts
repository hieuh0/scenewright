import { z } from 'zod';
import { SceneReviewSchema } from '@scenewright/shared';
import { HttpError, notFound, parseInput } from '../http/errors.js';
import { idParam } from '../http/params.js';
import { getState, setState } from '../repositories/app-state-repository.js';
import { listScenes } from '../repositories/scene-repository.js';
import { getVideo } from '../repositories/video-repository.js';
import type { RouteModule } from '../routes/route-module.js';

const RatingSchema = z.enum(['good', 'redo', 'skip']);

/** One scene on the review board: a human rating and notes, resolved rounds, and the last AI review. */
export const SceneFeedbackSchema = z.strictObject({
  rating: RatingSchema.optional(),
  text: z.string().max(5000).optional(),
  history: z
    .array(z.strictObject({ rating: RatingSchema, text: z.string().max(5000), resolved_at: z.iso.datetime() }))
    .max(100)
    .optional(),
  ai_review: SceneReviewSchema.optional(),
});

export const ReviewFeedbackSchema = z.record(z.string().min(1).max(128), SceneFeedbackSchema);
export type ReviewFeedback = z.infer<typeof ReviewFeedbackSchema>;

const MAX_SCENES = 500;

function stateKey(videoId: string): string {
  return `review_feedback:${videoId}`;
}

/** Stored feedback, dropping scenes that no longer exist and anything that no longer parses. */
export function readFeedback(raw: string | undefined, sceneIds: ReadonlySet<string>): ReviewFeedback {
  if (!raw) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return {};
  }
  const result = ReviewFeedbackSchema.safeParse(parsed);
  if (!result.success) return {};
  return Object.fromEntries(Object.entries(result.data).filter(([id]) => sceneIds.has(id)));
}

/**
 * The human review board's feedback per video (Flow Kit kept it in
 * tools/review_feedback.json). Stored in `app_state`, keyed by video, so
 * skills read the same data the dashboard writes.
 */
export const reviewFeedbackRoutes: RouteModule = (app) => {
  const sceneIdsOf = (videoId: string): Set<string> => {
    if (!getVideo(app.db, videoId)) throw notFound('Video');
    return new Set(listScenes(app.db, videoId).map((s) => s.id));
  };

  app.get('/videos/:id/review-feedback', (request) => {
    const videoId = idParam(request.params);
    const ids = sceneIdsOf(videoId);
    return readFeedback(getState(app.db, stateKey(videoId)), ids);
  });

  app.put('/videos/:id/review-feedback', (request) => {
    const videoId = idParam(request.params);
    const feedback = parseInput(ReviewFeedbackSchema, request.body);
    const ids = sceneIdsOf(videoId);
    const entries = Object.entries(feedback);
    if (entries.length > MAX_SCENES) throw new HttpError(400, `At most ${MAX_SCENES} scenes per video`);
    const unknown = entries.map(([id]) => id).filter((id) => !ids.has(id));
    if (unknown.length > 0) throw new HttpError(400, 'Feedback names scenes that are not in this video', { scene_ids: unknown });
    setState(app.db, stateKey(videoId), JSON.stringify(feedback));
    return feedback;
  });
};
