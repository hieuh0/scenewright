import { z } from 'zod';
import { IdSchema, TimestampSchema } from './common.js';
import { MediaStatusSchema, OrientationSchema, RequestTypeSchema } from './enums.js';

const ENTITY_REQUEST_TYPES = new Set<string>([
  'GENERATE_CHARACTER_IMAGE',
  'REGENERATE_CHARACTER_IMAGE',
  'EDIT_CHARACTER_IMAGE',
]);

/** A generation request for a scene or an entity reference image. */
export const RequestSchema = z.object({
  id: IdSchema,
  project_id: IdSchema.nullable(),
  video_id: IdSchema.nullable(),
  scene_id: IdSchema.nullable(),
  character_id: IdSchema.nullable(),
  type: RequestTypeSchema,
  orientation: OrientationSchema.nullable(),
  status: MediaStatusSchema,
  /** External operation id reported by the provider. */
  request_id: z.string().nullable(),
  media_id: z.string().nullable(),
  output_url: z.string().nullable(),
  error_message: z.string().nullable(),
  retry_count: z.number().int(),
  next_retry_at: z.string().nullable(),
  edit_prompt: z.string().nullable(),
  source_media_id: z.string().nullable(),
  provider: z.string().nullable(),
  created_at: TimestampSchema,
  updated_at: TimestampSchema,
});
export type Request = z.infer<typeof RequestSchema>;

export const RequestCreateSchema = z
  .strictObject({
    type: RequestTypeSchema,
    orientation: OrientationSchema.optional(),
    project_id: IdSchema.optional(),
    video_id: IdSchema.optional(),
    scene_id: IdSchema.optional(),
    character_id: IdSchema.optional(),
    edit_prompt: z.string().max(20_000).optional(),
    source_media_id: z.string().optional(),
    provider: z.string().optional(),
  })
  .superRefine((value, ctx) => {
    const required: (keyof typeof value)[] = ENTITY_REQUEST_TYPES.has(value.type)
      ? ['character_id', 'project_id']
      : ['scene_id', 'project_id', 'video_id'];
    for (const key of required) {
      if (!value[key]) {
        ctx.addIssue({ code: 'custom', path: [key], message: `${key} is required for ${value.type}` });
      }
    }
  });
export type RequestCreate = z.infer<typeof RequestCreateSchema>;
