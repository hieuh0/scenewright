import { z } from 'zod';

export const EntityTypeSchema = z.enum([
  'character',
  'location',
  'creature',
  'visual_asset',
  'generic_troop',
  'faction',
]);
export type EntityType = z.infer<typeof EntityTypeSchema>;

export const OrientationSchema = z.enum(['VERTICAL', 'HORIZONTAL']);
export type Orientation = z.infer<typeof OrientationSchema>;

/** Generation status of one media slot (image, video, upscale) or one request. */
export const MediaStatusSchema = z.enum(['PENDING', 'PROCESSING', 'COMPLETED', 'FAILED']);
export type MediaStatus = z.infer<typeof MediaStatusSchema>;

/**
 * ROOT starts a visual chain; CONTINUATION continues from `parent_scene_id`
 * (its image is an edit of the parent's image); INSERT is a scene spliced
 * into an existing order.
 */
export const ChainTypeSchema = z.enum(['ROOT', 'CONTINUATION', 'INSERT']);
export type ChainType = z.infer<typeof ChainTypeSchema>;

export const SceneSourceSchema = z.enum(['root', 'user', 'system']);
export type SceneSource = z.infer<typeof SceneSourceSchema>;

export const ProjectStatusSchema = z.enum(['ACTIVE', 'ARCHIVED', 'DELETED']);
export type ProjectStatus = z.infer<typeof ProjectStatusSchema>;

export const VideoStatusSchema = z.enum(['DRAFT', 'PROCESSING', 'COMPLETED', 'FAILED']);
export type VideoStatus = z.infer<typeof VideoStatusSchema>;

export const PaygateTierSchema = z.enum(['PAYGATE_TIER_ONE', 'PAYGATE_TIER_TWO']);
export type PaygateTier = z.infer<typeof PaygateTierSchema>;

/** veo: Veo 3.1 image-to-video. omni_flash: Omni Flash (frame, first+last, reference modes). */
export const VideoModelFamilySchema = z.enum(['veo', 'omni_flash']);
export type VideoModelFamily = z.infer<typeof VideoModelFamilySchema>;

export const RequestTypeSchema = z.enum([
  'GENERATE_IMAGE',
  'REGENERATE_IMAGE',
  'EDIT_IMAGE',
  'GENERATE_VIDEO',
  'REGENERATE_VIDEO',
  'GENERATE_VIDEO_REFS',
  'UPSCALE_VIDEO',
  'GENERATE_CHARACTER_IMAGE',
  'REGENERATE_CHARACTER_IMAGE',
  'EDIT_CHARACTER_IMAGE',
]);
export type RequestType = z.infer<typeof RequestTypeSchema>;

/**
 * How a job reaches Flow. `agent`: one message to Flow Agent for a whole batch.
 * `click`: the extension drives the composer and clicks Generate per job.
 */
export const DriverSchema = z.enum(['agent', 'click']);
export type Driver = z.infer<typeof DriverSchema>;

export const ProviderJobKindSchema = z.enum(['image', 'edit_image', 'i2v', 'r2v', 'upscale', 'upload', 't2v', 'character', 'flow_project', 'voice']);
export type ProviderJobKind = z.infer<typeof ProviderJobKindSchema>;

export const ProviderJobStatusSchema = z.enum([
  'QUEUED',
  'CLAIMED',
  'RUNNING',
  'SUCCEEDED',
  'FAILED',
  'CANCELLED',
]);
export type ProviderJobStatus = z.infer<typeof ProviderJobStatusSchema>;
