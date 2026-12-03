import { z } from 'zod';

/** Where a piece of imported media can be found after a Flow Kit import. */
export const ImportedMediaStateSchema = z.enum(['NEEDS_REDOWNLOAD', 'MISSING_LOCAL_FILE']);
export type ImportedMediaState = z.infer<typeof ImportedMediaStateSchema>;

export const MediaRedownloadSchema = z.object({
  id: z.number().int(),
  owner_type: z.enum(['project', 'entity', 'video', 'scene']),
  owner_id: z.string(),
  field: z.string(),
  media_id: z.string().nullable(),
  source_url: z.string(),
  state: ImportedMediaStateSchema,
  created_at: z.string(),
});
export type MediaRedownload = z.infer<typeof MediaRedownloadSchema>;
