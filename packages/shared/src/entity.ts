import { z } from 'zod';
import { IdSchema, NameSchema, TextSchema, TimestampSchema } from './common.js';
import { EntityTypeSchema } from './enums.js';

/**
 * A reference entity (character, location, prop, ...). Its reference image is
 * attached to scene generations so the subject looks the same in every scene.
 */
export const EntitySchema = z.object({
  id: IdSchema,
  name: z.string(),
  slug: z.string(),
  entity_type: EntityTypeSchema,
  description: z.string().nullable(),
  image_prompt: z.string().nullable(),
  voice_description: z.string().nullable(),
  reference_image_url: z.string().nullable(),
  media_id: z.string().nullable(),
  created_at: TimestampSchema,
  updated_at: TimestampSchema,
});
export type Entity = z.infer<typeof EntitySchema>;

/** Input for a new entity; `description` and `image_prompt` are built server-side. */
export const EntityCreateSchema = z.strictObject({
  name: NameSchema,
  entity_type: EntityTypeSchema.default('character'),
  description: TextSchema.optional(),
  /** About 30 words; meaningful for characters and creatures. */
  voice_description: z.string().max(500).optional(),
});
export type EntityCreate = z.input<typeof EntityCreateSchema>;

export const EntityUpdateSchema = z.strictObject({
  name: NameSchema.optional(),
  entity_type: EntityTypeSchema.optional(),
  description: TextSchema.nullable().optional(),
  image_prompt: TextSchema.nullable().optional(),
  voice_description: z.string().max(500).nullable().optional(),
  reference_image_url: z.string().nullable().optional(),
  media_id: z.string().nullable().optional(),
});
export type EntityUpdate = z.infer<typeof EntityUpdateSchema>;
