import { z } from 'zod';
import { CharacterViewSchema, FlowAssetRefSchema, IdSchema, VideoSettingsSchema } from '@scenewright/shared';

/** What a finished job updates: an entity's reference image or Flow character, or a scene slot. */
export const JobTargetSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('entity'), entity_id: IdSchema }),
  z.object({ type: z.literal('scene'), scene_id: IdSchema, slot: z.enum(['image', 'video']) }),
  z.object({ type: z.literal('flow_character'), entity_id: IdSchema }),
  z.object({ type: z.literal('flow_project') }),
]);
export type JobTarget = z.infer<typeof JobTargetSchema>;

/**
 * The `extra` column of a queue job: everything the click driver needs beyond
 * the prompt, plus the target that receives the result.
 */
export const JobExtraSchema = z.object({
  target: JobTargetSchema.nullable().default(null),
  model_label: z.string().nullable().default(null),
  ingredients: z.array(FlowAssetRefSchema).default([]),
  source: FlowAssetRefSchema.nullable().default(null),
  video: VideoSettingsSchema.nullable().default(null),
  upload: z.object({ path: z.string().min(1), mime: z.string().min(1), file_name: z.string().min(1) }).nullable().default(null),
  /** An upload job for an entity: make its Flow character from the uploaded picture once the upload is in Flow. */
  then_character: z.object({ views: z.array(CharacterViewSchema).default([]) }).nullable().default(null),
  /** A `character` job's Flow character; its picture comes from `source`. */
  character: z
    .object({
      name: z.string().min(1),
      personality: z.string().nullable(),
      voice: z.string().nullable(),
      voice_style: z.string().nullable(),
      /** Move this Flow character (listed under `name`) to Flow's trash instead of making one. */
      discard_id: z.string().nullable().optional(),
      /** Flow's "Portrait" / "Create body" pictures to make before Done. */
      views: z.array(CharacterViewSchema).default([]),
      /** What "Create body" is asked for: the body and outfit to draw. */
      body_prompt: z.string().nullable().default(null),
      /** Without a reference image: the look Flow draws the character from. */
      describe: z.string().nullable().default(null),
    })
    .nullable()
    .default(null),
  /** A `flow_project` job: the title the new Flow project gets. */
  flow_project: z.object({ title: z.string().min(1) }).nullable().default(null),
});
export type JobExtra = z.infer<typeof JobExtraSchema>;
export type JobExtraInput = z.input<typeof JobExtraSchema>;

export function parseJobExtra(raw: unknown): JobExtra | null {
  const parsed = JobExtraSchema.safeParse(raw ?? {});
  return parsed.success ? parsed.data : null;
}
