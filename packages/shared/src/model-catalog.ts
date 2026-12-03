import { z } from 'zod';

/**
 * A Flow model as the user sees it. Scenewright drives the Flow UI, so the
 * model is chosen by its visible label, not by an RPC model key.
 */
export const ModelInfoSchema = z.object({
  id: z.string(),
  kind: z.enum(['image', 'video']),
  /** Label shown in Flow's model picker. */
  ui_label: z.string(),
  family: z.string().nullable(),
  /** True once the label has been seen in the live Flow UI. */
  verified_in_ui: z.boolean(),
});
export type ModelInfo = z.infer<typeof ModelInfoSchema>;

export const ModelCatalogSchema = z.object({
  image_models: z.array(ModelInfoSchema),
  video_models: z.array(ModelInfoSchema),
  default_image_model: z.string(),
  default_video_model: z.string(),
});
export type ModelCatalog = z.infer<typeof ModelCatalogSchema>;

export const ModelDefaultsUpdateSchema = z.strictObject({
  default_image_model: z.string().min(1).optional(),
  default_video_model: z.string().min(1).optional(),
});
export type ModelDefaultsUpdate = z.infer<typeof ModelDefaultsUpdateSchema>;
