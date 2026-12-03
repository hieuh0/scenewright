import { z } from 'zod';
import { IdSchema, TimestampSchema } from './common.js';
import {
  DriverSchema,
  OrientationSchema,
  ProviderJobKindSchema,
  ProviderJobStatusSchema,
} from './enums.js';

const JsonObjectSchema = z.record(z.string(), z.unknown());

/**
 * A unit of work handed to a media provider. Jobs are created QUEUED, claimed
 * under a lease, heartbeated while running, then finish SUCCEEDED, FAILED or
 * CANCELLED. An expired lease makes the job claimable again.
 */
export const ProviderJobSchema = z.object({
  id: IdSchema,
  provider: z.string(),
  kind: ProviderJobKindSchema,
  driver: DriverSchema,
  status: ProviderJobStatusSchema,
  prompt: z.string(),
  orientation: OrientationSchema.nullable(),
  /** Input image for edit_image. */
  source_url: z.string().nullable(),
  /** Start frame for i2v. */
  start_url: z.string().nullable(),
  end_url: z.string().nullable(),
  extra: JsonObjectSchema.nullable(),
  claimed_by: z.string().nullable(),
  claimed_at: z.string().nullable(),
  lease_expires_at: z.string().nullable(),
  progress: z.number().int().min(0).max(100),
  progress_message: z.string().nullable(),
  result: JsonObjectSchema.nullable(),
  error_message: z.string().nullable(),
  retry_count: z.number().int(),
  created_at: TimestampSchema,
  updated_at: TimestampSchema,
});
export type ProviderJob = z.infer<typeof ProviderJobSchema>;

export const ProviderJobCreateSchema = z.strictObject({
  provider: z.string().min(1).default('flow'),
  kind: ProviderJobKindSchema,
  driver: DriverSchema.default('agent'),
  prompt: z.string().max(20_000).default(''),
  orientation: OrientationSchema.optional(),
  source_url: z.string().optional(),
  start_url: z.string().optional(),
  end_url: z.string().optional(),
  extra: JsonObjectSchema.optional(),
});
export type ProviderJobCreate = z.input<typeof ProviderJobCreateSchema>;
