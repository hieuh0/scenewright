import { z } from 'zod';
import { DriverSchema, OrientationSchema } from '../enums.js';
import { LocalPathSchema } from './post-production.js';

export const PrivacyStatusSchema = z.enum(['private', 'unlisted', 'public']);
export type PrivacyStatus = z.infer<typeof PrivacyStatusSchema>;

/** Channel directory name under ~/.scenewright/youtube/channels/. */
export const ChannelNameSchema = z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/, 'use letters, digits, - and _ (max 64)');

/** YouTube's limit on the tag field, counted the way the API counts it. */
export const YOUTUBE_TAGS_MAX_CHARS = 500;
export const YOUTUBE_TITLE_MAX_CHARS = 100;
export const YOUTUBE_DESCRIPTION_MAX_CHARS = 5000;
export const YOUTUBE_MAX_HASHTAGS = 15;

// ─── SEO ──────────────────────────────────────────────────────

/** Creative fields written by a person or an AI CLI; the server assembles and enforces limits. */
export const SeoDraftSchema = z.object({
  titles: z.array(z.string().trim().min(1).max(200)).min(1).max(5),
  hook: z.string().trim().min(1).max(500),
  summary: z.string().trim().min(1).max(3000),
  background: z.string().trim().max(2000).optional(),
  /** Chapter titles keyed by the first scene's display_order. */
  chapters: z.array(z.object({ scene: z.number().int().min(0), title: z.string().trim().min(1).max(100) })).max(50).optional(),
  hashtags: z.array(z.string().trim().min(1).max(100)).max(40).default([]),
  tags: z.array(z.string().trim().min(1).max(100)).max(100).default([]),
});
export type SeoDraft = z.infer<typeof SeoDraftSchema>;

export const SeoRequestSchema = z.strictObject({
  channel: ChannelNameSchema.optional(),
  language: z.string().min(2).max(10).optional(),
  niche: z.string().max(100).optional(),
  /** Provide the draft directly, or omit it to have the `seo_writer` CLI role write one. */
  draft: SeoDraftSchema.optional(),
});
export type SeoRequest = z.input<typeof SeoRequestSchema>;

export const SeoMetadataSchema = z.object({
  titles: z.array(z.object({ title: z.string(), chars: z.number().int() })),
  description: z.string(),
  hashtags: z.array(z.string()),
  tags: z.array(z.string()),
  /** Tag characters as YouTube counts them (quotes around tags with spaces, commas between). */
  tag_chars: z.number().int(),
  dropped_tags: z.array(z.string()),
  timestamps: z.array(z.string()),
});
export type SeoMetadata = z.infer<typeof SeoMetadataSchema>;

// ─── Thumbnails and branding ──────────────────────────────────

/** Queue a thumbnail image job; the image queue and extension render it in Flow. */
export const ThumbnailJobRequestSchema = z.strictObject({
  prompt: z.string().trim().min(1).max(20_000),
  character_names: z.array(z.string().trim().min(1).max(200)).max(10).default([]),
  orientation: OrientationSchema.default('HORIZONTAL'),
  driver: DriverSchema.default('agent'),
  variant: z.number().int().min(1).max(10).optional(),
});
export type ThumbnailJobRequest = z.input<typeof ThumbnailJobRequestSchema>;

export const ThumbnailComposeSchema = z.strictObject({
  image_path: LocalPathSchema,
  /** Hook: 2-3 power words. */
  line1: z.string().trim().min(1).max(60).optional(),
  /** Context: 5-8 words. */
  line2: z.string().trim().min(1).max(100).optional(),
  /** Logo from the channel directory, or an explicit file. */
  channel: ChannelNameSchema.optional(),
  logo_path: LocalPathSchema.optional(),
  output_path: LocalPathSchema.optional(),
});
export type ThumbnailCompose = z.input<typeof ThumbnailComposeSchema>;

export const BrandVideoSchema = z.strictObject({
  channel: ChannelNameSchema,
  video_path: LocalPathSchema,
  intro: z.boolean().default(true),
  outro: z.boolean().default(true),
  logo_size: z.number().int().min(16).max(1000).optional(),
  output_path: LocalPathSchema.optional(),
});
export type BrandVideo = z.input<typeof BrandVideoSchema>;

// ─── YouTube upload ───────────────────────────────────────────

export const YoutubeUploadSchema = z.strictObject({
  video_path: LocalPathSchema,
  title: z.string().trim().min(1).max(YOUTUBE_TITLE_MAX_CHARS),
  description: z.string().max(YOUTUBE_DESCRIPTION_MAX_CHARS).default(''),
  tags: z.array(z.string().trim().min(1).max(100)).max(100).default([]),
  category_id: z.string().regex(/^\d{1,3}$/).optional(),
  privacy_status: PrivacyStatusSchema.default('private'),
  /** ISO-8601 time; scheduled uploads are private until then. */
  schedule_at: z.iso.datetime({ offset: true }).optional(),
  thumbnail_path: LocalPathSchema.optional(),
  /** Detected from duration and aspect ratio when omitted. */
  is_short: z.boolean().optional(),
  /** Scenewright video to record the YouTube id on. */
  video_id: z.string().min(1).max(128).optional(),
});
export type YoutubeUpload = z.input<typeof YoutubeUploadSchema>;
