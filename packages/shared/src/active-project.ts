import { z } from 'zod';
import { IdSchema } from './common.js';
import { OrientationSchema, ProjectStatusSchema } from './enums.js';

export const ActiveProjectSchema = z.object({
  project_id: IdSchema.nullable(),
  project_name: z.string().nullable(),
  video_id: IdSchema.nullable(),
  orientation: OrientationSchema.nullable(),
  material: z.string().nullable(),
  status: ProjectStatusSchema.nullable(),
  /** explicit: set by the user; fallback_most_recent: newest project; none: no projects. */
  source: z.enum(['explicit', 'fallback_most_recent', 'none']),
});
export type ActiveProject = z.infer<typeof ActiveProjectSchema>;

export const SetActiveProjectSchema = z.strictObject({
  project_id: IdSchema,
});
