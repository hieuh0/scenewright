import { z } from 'zod';
import { OrientationSchema } from '../enums.js';

/** An absolute or working-directory-relative path to a local media file. */
export const LocalPathSchema = z.string().trim().min(1).max(4096);

// ─── Text overlays ─────────────────────────────────────────────

/** date: cyan; name and stat: white; cost: gold. */
export const TextOverlayStyleSchema = z.enum(['date', 'name', 'stat', 'cost']);
export type TextOverlayStyle = z.infer<typeof TextOverlayStyleSchema>;

export const TEXT_OVERLAY_MAX_CHARS = 40;
export const TEXT_OVERLAY_MAX_PER_SCENE = 2;

export const TextOverlayItemSchema = z.strictObject({
  text: z.string().trim().min(1).max(TEXT_OVERLAY_MAX_CHARS),
  style: TextOverlayStyleSchema,
});
export type TextOverlayItem = z.infer<typeof TextOverlayItemSchema>;

/** Keyed by scene display_order (as a string), at most two items per scene. */
export const TextOverlayMapSchema = z.record(
  z.string().regex(/^\d+$/, 'keys are scene display_order values'),
  z.array(TextOverlayItemSchema).min(1).max(TEXT_OVERLAY_MAX_PER_SCENE),
);
export type TextOverlayMap = z.infer<typeof TextOverlayMapSchema>;

// ─── Subtitles ─────────────────────────────────────────────────

export const SubtitleStyleSchema = z.enum(['cinematic_gold', 'clean_white', 'cyber_amber', 'emerald_hud']);
export type SubtitleStyle = z.infer<typeof SubtitleStyleSchema>;

export const SubtitleRequestSchema = z.strictObject({
  orientation: OrientationSchema.optional(),
  /** Seconds subtracted from each scene's end so a cue clears before the cut. */
  buffer_s: z.number().min(0).max(5).default(0.5),
  /** Used for scenes with no known duration. */
  default_scene_duration_s: z.number().positive().max(120).default(8),
});
export type SubtitleRequest = z.input<typeof SubtitleRequestSchema>;

// ─── Final film assembly ───────────────────────────────────────

const unitVolume = z.number().min(0).max(2);
const fadeSeconds = z.number().min(0).max(10);

export const MusicBedSchema = z.strictObject({
  path: LocalPathSchema,
  volume: unitVolume.default(0.3),
  fade_in_s: fadeSeconds.default(2),
  fade_out_s: fadeSeconds.default(3),
});
export type MusicBed = z.infer<typeof MusicBedSchema>;

/**
 * Build the final film for a video from its scenes' local clips.
 * With `fit_narration`, each scene with a narration WAV is cut to
 * narration length + `buffer_s`; scenes without narration keep their length.
 */
export const FilmRequestSchema = z.strictObject({
  orientation: OrientationSchema.optional(),
  fit_narration: z.boolean().default(true),
  buffer_s: z.number().min(0).max(5).default(0.5),
  /** Skip the static first frames of each Flow clip (Flow Kit used 1s). */
  skip_head_s: z.number().min(0).max(3).default(1),
  sfx_volume: unitVolume.default(0.3),
  narration_volume: unitVolume.default(1.5),
  /** Cross-dissolve consecutive CONTINUATION scenes of one chain. */
  crossfade_chains: z.boolean().default(true),
  crossfade_s: z.number().min(0.1).max(2).default(0.5),
  /** Burn the video's saved text overlays. */
  text_overlays: z.boolean().default(true),
  subtitles: z.strictObject({ style: SubtitleStyleSchema.default('cinematic_gold') }).optional(),
  music: MusicBedSchema.optional(),
  fps: z.number().int().min(12).max(60).default(24),
});
export type FilmRequest = z.input<typeof FilmRequestSchema>;

// ─── TTS (OmniVoice) ──────────────────────────────────────────

export const VoiceTemplateNameSchema = z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/, 'use letters, digits, - and _ (max 64)');
const speed = z.number().min(0.5).max(2).default(1);

export const TtsGenerateSchema = z.strictObject({
  text: z.string().trim().min(1).max(5000),
  instruct: z.string().max(500).optional(),
  template: VoiceTemplateNameSchema.optional(),
  ref_audio: LocalPathSchema.optional(),
  ref_text: z.string().max(2000).optional(),
  speed,
});
export type TtsGenerate = z.input<typeof TtsGenerateSchema>;

export const NarrateVideoSchema = z.strictObject({
  template: VoiceTemplateNameSchema.optional(),
  instruct: z.string().max(500).optional(),
  ref_audio: LocalPathSchema.optional(),
  ref_text: z.string().max(2000).optional(),
  speed,
  from_scene: z.number().int().min(0).optional(),
  to_scene: z.number().int().min(0).optional(),
});
export type NarrateVideo = z.input<typeof NarrateVideoSchema>;

export const VoiceTemplateSchema = z.object({
  name: VoiceTemplateNameSchema,
  audio_path: z.string(),
  text: z.string(),
  instruct: z.string().nullable(),
  duration: z.number().nullable(),
  source: z.enum(['generated', 'imported']),
});
export type VoiceTemplate = z.infer<typeof VoiceTemplateSchema>;

export const VoiceTemplateCreateSchema = z.strictObject({
  name: VoiceTemplateNameSchema,
  text: z.string().trim().min(1).max(2000),
  instruct: z.string().max(500).optional(),
  speed,
});
export type VoiceTemplateCreate = z.input<typeof VoiceTemplateCreateSchema>;

/** Register an existing recording as a voice template (3-10s of clear speech works best). */
export const VoiceTemplateImportSchema = z
  .strictObject({
    name: VoiceTemplateNameSchema,
    audio_path: LocalPathSchema,
    /** Transcript of the recording; required unless `transcribe` is true. */
    ref_text: z.string().trim().min(1).max(2000).optional(),
    transcribe: z.boolean().default(false),
    instruct: z.string().max(500).optional(),
  })
  .refine((value) => value.ref_text !== undefined || value.transcribe, {
    message: 'Provide ref_text, or set transcribe to true',
    path: ['ref_text'],
  });
export type VoiceTemplateImport = z.input<typeof VoiceTemplateImportSchema>;

// ─── Music (Suno) ─────────────────────────────────────────────

export const SunoModelSchema = z.enum(['V4', 'V4_5', 'V4_5PLUS', 'V4_5ALL', 'V5', 'V5_5']);

export const MusicGenerateSchema = z.strictObject({
  /** Lyrics with [Verse]/[Chorus] tags in custom mode, a description otherwise. */
  prompt: z.string().max(5000).default(''),
  style: z.string().max(1000).default(''),
  title: z.string().max(200).default(''),
  instrumental: z.boolean().default(false),
  model: SunoModelSchema.optional(),
  custom_mode: z.boolean().default(true),
  template_id: z.string().regex(/^[a-z0-9_-]{1,64}$/).optional(),
  poll: z.boolean().default(false),
});
export type MusicGenerate = z.input<typeof MusicGenerateSchema>;

export const MusicLyricsSchema = z.strictObject({
  prompt: z.string().trim().min(1).max(5000),
  template_id: z.string().regex(/^[a-z0-9_-]{1,64}$/).optional(),
  poll: z.boolean().default(false),
});

export const MusicExtendSchema = z.strictObject({
  audio_id: z.string().trim().min(1).max(200),
  prompt: z.string().max(5000).default(''),
  continue_at: z.number().min(0).optional(),
  model: SunoModelSchema.optional(),
  default_param_flag: z.boolean().default(true),
  poll: z.boolean().default(false),
});

/** Vocal removal and WAV conversion both act on one clip of a finished task. */
export const MusicClipActionSchema = z.strictObject({
  task_id: z.string().trim().min(1).max(200),
  audio_id: z.string().trim().min(1).max(200),
  poll: z.boolean().default(false),
});

export const MusicDownloadSchema = z.strictObject({
  project_id: z.string().min(1).max(128).optional(),
});
