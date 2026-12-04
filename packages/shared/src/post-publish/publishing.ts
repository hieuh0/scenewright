import { z } from 'zod';
import { DriverSchema, OrientationSchema } from '../enums.js';
import { LocalPathSchema } from './post-production.js';

/** Channel directory name under ~/.scenewright/youtube/channels/. */
export const ChannelNameSchema = z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/, 'use letters, digits, - and _ (max 64)');

/** YouTube's limit on the tag field, counted the way the API counts it. */
export const YOUTUBE_TAGS_MAX_CHARS = 500;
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
