import { z } from 'zod';
import { IdSchema, TextSchema, TimestampSchema } from './common.js';
import { ChainTypeSchema, MediaStatusSchema, SceneSourceSchema } from './enums.js';

const nullableString = z.string().nullable();

/**
 * A scene inside a video. Both orientations are tracked side by side: each has
 * an image, a video and an upscale slot (url, Flow media id, status), plus the
 * end-frame media id used when a CONTINUATION chain hands off to the next scene.
 */
export const SceneSchema = z.object({
  id: IdSchema,
  video_id: IdSchema,
  display_order: z.number().int(),
  prompt: nullableString,
  image_prompt: nullableString,
  video_prompt: nullableString,
  /** Entity names or slugs (characters, locations, props) referenced by this scene. */
  character_names: z.array(z.string()).nullable(),
  parent_scene_id: IdSchema.nullable(),
  chain_type: ChainTypeSchema,
  source: SceneSourceSchema,

  vertical_image_url: nullableString,
  vertical_image_media_id: nullableString,
  vertical_image_status: MediaStatusSchema,
  vertical_video_url: nullableString,
  vertical_video_media_id: nullableString,
  vertical_video_status: MediaStatusSchema,
  vertical_upscale_url: nullableString,
  vertical_upscale_media_id: nullableString,
  vertical_upscale_status: MediaStatusSchema,

  horizontal_image_url: nullableString,
  horizontal_image_media_id: nullableString,
  horizontal_image_status: MediaStatusSchema,
  horizontal_video_url: nullableString,
  horizontal_video_media_id: nullableString,
  horizontal_video_status: MediaStatusSchema,
  horizontal_upscale_url: nullableString,
  horizontal_upscale_media_id: nullableString,
  horizontal_upscale_status: MediaStatusSchema,

  vertical_end_scene_media_id: nullableString,
  horizontal_end_scene_media_id: nullableString,

  trim_start: z.number().nullable(),
  trim_end: z.number().nullable(),
  duration: z.number().nullable(),
  /** Motion from this scene to the next one in its chain. */
  transition_prompt: nullableString,
  narrator_text: nullableString,
  created_at: TimestampSchema,
  updated_at: TimestampSchema,
});
export type Scene = z.infer<typeof SceneSchema>;

const CharacterNamesSchema = z.array(z.string().trim().min(1).max(200)).max(50);

export const SceneCreateSchema = z.strictObject({
  /** Defaults to the end of the video. */
  display_order: z.number().int().min(0).optional(),
  prompt: TextSchema.min(1),
  image_prompt: TextSchema.optional(),
  video_prompt: TextSchema.optional(),
  transition_prompt: TextSchema.optional(),
  narrator_text: TextSchema.optional(),
  character_names: CharacterNamesSchema.optional(),
  parent_scene_id: IdSchema.optional(),
  chain_type: ChainTypeSchema.default('ROOT'),
  source: SceneSourceSchema.default('root'),
});
export type SceneCreate = z.input<typeof SceneCreateSchema>;

const optionalNullableString = z.string().nullable().optional();
const optionalStatus = MediaStatusSchema.optional();

export const SceneUpdateSchema = z.strictObject({
  prompt: TextSchema.nullable().optional(),
  image_prompt: TextSchema.nullable().optional(),
  video_prompt: TextSchema.nullable().optional(),
  character_names: CharacterNamesSchema.nullable().optional(),
  parent_scene_id: IdSchema.nullable().optional(),
  chain_type: ChainTypeSchema.optional(),
  source: SceneSourceSchema.optional(),
  display_order: z.number().int().min(0).optional(),

  vertical_image_url: optionalNullableString,
  vertical_image_media_id: optionalNullableString,
  vertical_image_status: optionalStatus,
  vertical_video_url: optionalNullableString,
  vertical_video_media_id: optionalNullableString,
  vertical_video_status: optionalStatus,
  vertical_upscale_url: optionalNullableString,
  vertical_upscale_media_id: optionalNullableString,
  vertical_upscale_status: optionalStatus,

  horizontal_image_url: optionalNullableString,
  horizontal_image_media_id: optionalNullableString,
  horizontal_image_status: optionalStatus,
  horizontal_video_url: optionalNullableString,
  horizontal_video_media_id: optionalNullableString,
  horizontal_video_status: optionalStatus,
  horizontal_upscale_url: optionalNullableString,
  horizontal_upscale_media_id: optionalNullableString,
  horizontal_upscale_status: optionalStatus,

  vertical_end_scene_media_id: optionalNullableString,
  horizontal_end_scene_media_id: optionalNullableString,

  transition_prompt: TextSchema.nullable().optional(),
  trim_start: z.number().nonnegative().nullable().optional(),
  trim_end: z.number().nonnegative().nullable().optional(),
  duration: z.number().nonnegative().nullable().optional(),
  narrator_text: TextSchema.nullable().optional(),
});
export type SceneUpdate = z.infer<typeof SceneUpdateSchema>;

/** Query for bulk-removing generated scenes from a video. */
export const SceneCleanupQuerySchema = z.strictObject({
  source: z.enum(['system', 'user']).default('system'),
});
