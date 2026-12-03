import { z } from 'zod';
import { OrientationSchema } from '../enums.js';

/**
 * AI CLIs that can do vision or writing work. `manual` is the operator or the
 * agent driving Scenewright: there is no binary, contact sheets are built by
 * the server and the scores come back through `review-submit`.
 */
export const CliProviderSchema = z.enum(['claude', 'agy', 'codex', 'manual']);
export type CliProvider = z.infer<typeof CliProviderSchema>;

/** Jobs an AI CLI does for Scenewright; each can run on a different provider. */
export const CliRoleSchema = z.enum(['video_review', 'seo_writer']);
export type CliRole = z.infer<typeof CliRoleSchema>;

export const RoleEntrySchema = z.strictObject({
  provider: CliProviderSchema,
  model: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .refine((value) => !value.startsWith('-'), 'model must not start with "-"')
    .nullable()
    .default(null),
  effort: z.string().trim().min(1).max(20).nullable().default(null),
});
export type RoleEntry = z.infer<typeof RoleEntrySchema>;

export const RolesUpdateSchema = z.strictObject({
  roles: z.partialRecord(CliRoleSchema, RoleEntrySchema),
});
export type RolesUpdate = z.input<typeof RolesUpdateSchema>;

// ─── Review results ───────────────────────────────────────────

export const ReviewSeveritySchema = z.enum(['CRITICAL', 'HIGH', 'MINOR']);
export type ReviewSeverity = z.infer<typeof ReviewSeveritySchema>;

export const VideoErrorSchema = z.object({
  severity: ReviewSeveritySchema,
  time_range: z.string(),
  description: z.string(),
});
export type VideoError = z.infer<typeof VideoErrorSchema>;

const score = z.number().min(0).max(10);

export const DimensionScoresSchema = z.object({
  character_consistency: score,
  prompt_adherence: score,
  motion_quality: score,
  visual_fidelity: score,
  temporal_coherence: score,
  composition: score,
});
export type DimensionScores = z.infer<typeof DimensionScoresSchema>;

export const SegmentScoreSchema = z.object({ time_range: z.string(), score: z.number() });
export type SegmentScore = z.infer<typeof SegmentScoreSchema>;

export const ReviewVerdictSchema = z.enum(['excellent', 'good', 'acceptable', 'poor', 'unusable']);
export type ReviewVerdict = z.infer<typeof ReviewVerdictSchema>;

export const SceneReviewSchema = z.object({
  scene_id: z.string(),
  overall_score: z.number(),
  verdict: ReviewVerdictSchema,
  dimensions: DimensionScoresSchema,
  errors: z.array(VideoErrorSchema),
  usable_segments: z.array(SegmentScoreSchema),
  /** Human-readable comments: what to change before regenerating. */
  fix_guide: z.string(),
  frames_analyzed: z.number().int(),
  fps_used: z.number(),
  has_critical_errors: z.boolean(),
  provider: CliProviderSchema,
});
export type SceneReview = z.infer<typeof SceneReviewSchema>;

export const VideoReviewSchema = z.object({
  video_id: z.string(),
  mode: z.enum(['light', 'deep']),
  orientation: OrientationSchema,
  overall_score: z.number(),
  verdict: ReviewVerdictSchema,
  scene_reviews: z.array(SceneReviewSchema),
  scenes_reviewed: z.number().int(),
  scenes_skipped: z.number().int(),
  skipped: z.array(z.object({ scene_id: z.string(), reason: z.string() })),
});
export type VideoReview = z.infer<typeof VideoReviewSchema>;

export const ReviewModeSchema = z.enum(['light', 'deep']);
export type ReviewMode = z.infer<typeof ReviewModeSchema>;

export const ReviewRequestSchema = z.strictObject({
  mode: ReviewModeSchema.default('light'),
  orientation: OrientationSchema.optional(),
  scene_ids: z.array(z.string().min(1).max(128)).max(200).optional(),
});
export type ReviewRequest = z.input<typeof ReviewRequestSchema>;

/** One scene scored by hand: the same JSON a CLI reviewer answers with. */
export const SceneScoreInputSchema = z.strictObject({
  scene_id: z.string().min(1).max(128),
  dimensions: DimensionScoresSchema,
  errors: z.array(VideoErrorSchema).default([]),
  usable_segments: z.array(SegmentScoreSchema).default([]),
  n_frames: z.number().int().min(0).default(0),
  fps: z.number().positive().default(4),
});

export const ReviewSubmitSchema = z.strictObject({
  mode: ReviewModeSchema.default('light'),
  orientation: OrientationSchema.optional(),
  scores: z.array(SceneScoreInputSchema).min(1).max(200),
});
export type ReviewSubmit = z.input<typeof ReviewSubmitSchema>;

/** A person's verdict on a scene on the review board. */
export const ReviewRatingSchema = z.enum(['good', 'redo', 'skip']);
export type ReviewRating = z.infer<typeof ReviewRatingSchema>;

export const FeedbackHistoryEntrySchema = z.strictObject({
  rating: ReviewRatingSchema,
  text: z.string().max(5000),
  resolved_at: z.iso.datetime(),
});
export type FeedbackHistoryEntry = z.infer<typeof FeedbackHistoryEntrySchema>;

/** One scene on the review board: a human rating and notes, resolved rounds, and the last AI review. */
export const SceneFeedbackSchema = z.strictObject({
  rating: ReviewRatingSchema.optional(),
  text: z.string().max(5000).optional(),
  history: z.array(FeedbackHistoryEntrySchema).max(100).optional(),
  ai_review: SceneReviewSchema.optional(),
});
export type SceneFeedback = z.infer<typeof SceneFeedbackSchema>;

/** The review board's feedback for one video, keyed by scene id. */
export const ReviewFeedbackSchema = z.record(z.string().min(1).max(128), SceneFeedbackSchema);
export type ReviewFeedback = z.infer<typeof ReviewFeedbackSchema>;
