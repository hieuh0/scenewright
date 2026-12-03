import { z } from 'zod';
import { IdSchema, MaterialIdSchema, NameSchema, TextSchema, TimestampSchema } from './common.js';
import { EntityCreateSchema } from './entity.js';
import {
  PaygateTierSchema,
  ProjectStatusSchema,
  VideoModelFamilySchema,
} from './enums.js';

export const ProjectSchema = z.object({
  id: IdSchema,
  name: z.string(),
  description: z.string().nullable(),
  story: z.string().nullable(),
  thumbnail_url: z.string().nullable(),
  language: z.string(),
  status: ProjectStatusSchema,
  user_paygate_tier: PaygateTierSchema,
  narrator_voice: z.string().nullable(),
  narrator_ref_audio: z.string().nullable(),
  material: MaterialIdSchema,
  /** When true, video prompts keep background music. */
  allow_music: z.boolean(),
  /** When true, video prompts keep character dialogue. */
  allow_voice: z.boolean(),
  video_model_family: VideoModelFamilySchema,
  created_at: TimestampSchema,
  updated_at: TimestampSchema,
});
export type Project = z.infer<typeof ProjectSchema>;

export const ProjectCreateSchema = z.strictObject({
  name: NameSchema,
  description: TextSchema.optional(),
  story: TextSchema.optional(),
  language: z.string().min(2).max(16).default('en'),
  user_paygate_tier: PaygateTierSchema.default('PAYGATE_TIER_ONE'),
  material: MaterialIdSchema.default('realistic'),
  allow_music: z.boolean().default(false),
  allow_voice: z.boolean().default(false),
  video_model_family: VideoModelFamilySchema.default('veo'),
  /** Reference entities created and linked together with the project. */
  entities: z.array(EntityCreateSchema).max(200).optional(),
});
export type ProjectCreate = z.input<typeof ProjectCreateSchema>;

export const ProjectUpdateSchema = z.strictObject({
  name: NameSchema.optional(),
  description: TextSchema.nullable().optional(),
  story: TextSchema.nullable().optional(),
  thumbnail_url: z.string().nullable().optional(),
  language: z.string().min(2).max(16).optional(),
  status: ProjectStatusSchema.optional(),
  user_paygate_tier: PaygateTierSchema.optional(),
  narrator_voice: z.string().nullable().optional(),
  narrator_ref_audio: z.string().nullable().optional(),
  material: MaterialIdSchema.optional(),
  allow_music: z.boolean().optional(),
  allow_voice: z.boolean().optional(),
  video_model_family: VideoModelFamilySchema.optional(),
});
export type ProjectUpdate = z.infer<typeof ProjectUpdateSchema>;

export const ProjectListQuerySchema = z.strictObject({
  status: ProjectStatusSchema.optional(),
});
