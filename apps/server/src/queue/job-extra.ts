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

/** A local image the server serves to the extension while the job runs. */
export const LocalFileSchema = z.object({ path: z.string().min(1), mime: z.string().min(1), file_name: z.string().min(1) });
export type LocalFile = z.infer<typeof LocalFileSchema>;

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
  upload: LocalFileSchema.nullable().default(null),
  /** A `character` job's Flow character; its picture comes from `portrait_file`, `source` or `describe`. */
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
      /** Uploaded straight into the new character's Portrait slot. */
      portrait_file: LocalFileSchema.nullable().default(null),
      /** Uploaded into the Body slot instead of drawing a body. */
      body_file: LocalFileSchema.nullable().default(null),
    })
    .nullable()
    .default(null),
  /** A `flow_project` job: the title the new Flow project gets. */
  flow_project: z.object({ title: z.string().min(1) }).nullable().default(null),
  /** A `voice` job: read Flow's voices and, with `preview`, have Flow speak the line. */
  voice: z
    .object({
      preview: z.object({ name: z.string().min(1), text: z.string().min(1), style: z.string().nullable(), key: z.string().min(1) }).nullable(),
    })
    .nullable()
    .default(null),
});
export type JobExtra = z.infer<typeof JobExtraSchema>;
export type JobExtraInput = z.input<typeof JobExtraSchema>;

export function parseJobExtra(raw: unknown): JobExtra | null {
  const parsed = JobExtraSchema.safeParse(raw ?? {});
  return parsed.success ? parsed.data : null;
}
