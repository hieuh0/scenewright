import { z } from 'zod';

/**
 * A visual style. `style_instruction` is used for living subjects (characters,
 * creatures, troops, factions). `environment_style_instruction`, when set, is
 * used instead for locations and props so that character-only descriptors
 * (skin, eyes, anatomy) never leak into them.
 */
export const MaterialSchema = z.object({
  id: z.string(),
  name: z.string(),
  style_instruction: z.string(),
  environment_style_instruction: z.string().nullable(),
  negative_prompt: z.string().nullable(),
  /** Prepended to every scene prompt of a project using this material. */
  scene_prefix: z.string().nullable(),
  lighting: z.string(),
  is_builtin: z.boolean(),
});
export type Material = z.infer<typeof MaterialSchema>;

export const DEFAULT_LIGHTING = 'Studio lighting, highly detailed';

export const MaterialCreateSchema = z.strictObject({
  id: z.string().regex(/^[a-z][a-z0-9_]{1,63}$/, 'id must be a lowercase slug'),
  name: z.string().trim().min(1).max(100),
  style_instruction: z.string().trim().min(10).max(2000),
  environment_style_instruction: z.string().trim().min(10).max(2000).optional(),
  negative_prompt: z.string().max(1000).optional(),
  scene_prefix: z.string().max(500).optional(),
  lighting: z.string().max(200).default(DEFAULT_LIGHTING),
});
export type MaterialCreate = z.input<typeof MaterialCreateSchema>;
