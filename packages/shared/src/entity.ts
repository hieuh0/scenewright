import { z } from 'zod';
import { IdSchema, NameSchema, TextSchema, TimestampSchema } from './common.js';
import { EntityTypeSchema } from './enums.js';

/** The voices Flow offers for a character (Gemini voices, seen 04/12/2026). */
export const FLOW_VOICES = [
  'Achernar', 'Achird', 'Algenib', 'Algieba', 'Alnilam', 'Aoede', 'Autonoe', 'Callirrhoe', 'Charon', 'Despina',
  'Enceladus', 'Erinome', 'Fenrir', 'Gacrux', 'Iapetus', 'Kore', 'Laomedeia', 'Leda', 'Orus', 'Pulcherrima',
  'Puck', 'Rasalgethi', 'Sadachbia', 'Sadaltager', 'Schedar', 'Sulafat', 'Umbriel', 'Vindemiatrix', 'Zephyr', 'Zubenelgenubi',
] as const;
export const FlowVoiceSchema = z.enum(FLOW_VOICES);
export type FlowVoice = z.infer<typeof FlowVoiceSchema>;

/** Flow limits a character's personality and voice performance notes; keep them short. */
const PersonalitySchema = z.string().trim().min(1).max(1000);
const VoiceStyleSchema = z.string().trim().min(1).max(500);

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
  /** How the character acts, for its Flow character. */
  personality: z.string().nullable(),
  /** The Flow voice its Flow character speaks with. */
  flow_voice: FlowVoiceSchema.nullable(),
  /** How that voice performs (Flow's "Customize performance"). */
  voice_style: z.string().nullable(),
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
  personality: PersonalitySchema.optional(),
  flow_voice: FlowVoiceSchema.optional(),
  voice_style: VoiceStyleSchema.optional(),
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
  personality: PersonalitySchema.nullable().optional(),
  flow_voice: FlowVoiceSchema.nullable().optional(),
  voice_style: VoiceStyleSchema.nullable().optional(),
});
export type EntityUpdate = z.infer<typeof EntityUpdateSchema>;

/** An entity's character in a Flow project. */
export const FlowCharacterSchema = z.object({
  project_id: IdSchema,
  character_id: IdSchema,
  flow_character_id: z.string(),
  name: z.string(),
  voice: z.string().nullable(),
  job_id: z.string().nullable(),
  created_at: TimestampSchema,
  updated_at: TimestampSchema,
});
export type FlowCharacter = z.infer<typeof FlowCharacterSchema>;
