import { z } from 'zod';
import { IdSchema, NameSchema, TextSchema, TimestampSchema } from './common.js';
import { OrientationSchema, VideoStatusSchema } from './enums.js';

export const VideoSchema = z.object({
  id: IdSchema,
  project_id: IdSchema,
  title: z.string(),
  description: z.string().nullable(),
  display_order: z.number().int(),
  status: VideoStatusSchema,
  orientation: OrientationSchema.nullable(),
  vertical_url: z.string().nullable(),
  horizontal_url: z.string().nullable(),
  thumbnail_url: z.string().nullable(),
  duration: z.number().nullable(),
  /** Desired final length in seconds; concat trims to it. */
  target_duration_s: z.number().nullable(),
  resolution: z.string().nullable(),
  youtube_id: z.string().nullable(),
  privacy: z.string(),
  tags: z.string().nullable(),
  created_at: TimestampSchema,
  updated_at: TimestampSchema,
});
export type Video = z.infer<typeof VideoSchema>;

export const VideoCreateSchema = z.strictObject({
  title: NameSchema,
  description: TextSchema.optional(),
  display_order: z.number().int().min(0).optional(),
  orientation: OrientationSchema.optional(),
  target_duration_s: z.number().positive().optional(),
});
export type VideoCreate = z.input<typeof VideoCreateSchema>;

export const VideoUpdateSchema = z.strictObject({
  title: NameSchema.optional(),
  description: TextSchema.nullable().optional(),
  display_order: z.number().int().min(0).optional(),
  status: VideoStatusSchema.optional(),
  orientation: OrientationSchema.nullable().optional(),
  vertical_url: z.string().nullable().optional(),
  horizontal_url: z.string().nullable().optional(),
  thumbnail_url: z.string().nullable().optional(),
  duration: z.number().nonnegative().nullable().optional(),
  target_duration_s: z.number().positive().nullable().optional(),
  resolution: z.string().nullable().optional(),
  youtube_id: z.string().nullable().optional(),
  privacy: z.enum(['public', 'unlisted', 'private']).optional(),
  tags: z.string().nullable().optional(),
});
export type VideoUpdate = z.infer<typeof VideoUpdateSchema>;
