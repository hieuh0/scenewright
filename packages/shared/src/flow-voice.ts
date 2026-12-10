import { z } from 'zod';
import { FLOW_VOICES, type FlowVoice } from './entity.js';
import type { QueueJob } from './flow-job.js';

/** Flow's preview line is capped at 120 characters (its "Sample dialogue" box, seen 10/12/2026). */
export const VOICE_PREVIEW_TEXT_MAX = 120;

/**
 * A preview WAV sent over the extension's socket as base64. The socket takes
 * 1 MiB a message, so a preview stays under ~700 KB (about 15 s of Flow's audio).
 */
export const VOICE_PREVIEW_BASE64_MAX = 960_000;

/** One voice as Flow's Voices tab lists it: its name and "<Gender>, <trait>, <pitch>". */
export const FlowVoiceInfoSchema = z.object({
  name: z.string().min(1).max(60),
  description: z.string().max(200),
});
export type FlowVoiceInfo = z.infer<typeof FlowVoiceInfoSchema>;

/** The Voices tab as read on 10/12/2026: used until the extension reads it again. */
const BUILTIN_DESCRIPTIONS: Readonly<Record<FlowVoice, string>> = {
  Achernar: 'Female, soft, high pitch',
  Achird: 'Male, friendly, mid pitch',
  Algenib: 'Male, gravelly, low pitch',
  Algieba: 'Male, easy-going, mid-low pitch',
  Alnilam: 'Male, firm, mid-low pitch',
  Aoede: 'Female, breezy, mid pitch',
  Autonoe: 'Female, bright, mid pitch',
  Callirrhoe: 'Female, easy-going, mid pitch',
  Charon: 'Male, informative, lower pitch',
  Despina: 'Female, smooth, mid pitch',
  Enceladus: 'Male, breathy, lower pitch',
  Erinome: 'Female, clear, mid pitch',
  Fenrir: 'Male, excitable, younger pitch',
  Gacrux: 'Female, mature, mid pitch',
  Iapetus: 'Male, clear, mid-low pitch',
  Kore: 'Female, firm, mid pitch',
  Laomedeia: 'Female, upbeat, mid-high pitch',
  Leda: 'Female, youthful, mid-high pitch',
  Orus: 'Male, firm, mid-low pitch',
  Puck: 'Male, upbeat, mid pitch',
  Pulcherrima: 'Ungendered, forward, mid-high pitch',
  Rasalgethi: 'Male, informative, mid pitch',
  Sadachbia: 'Male, lively, low pitch',
  Sadaltager: 'Male, knowledgeable, mid pitch',
  Schedar: 'Male, even, mid-low pitch',
  Sulafat: 'Female, warm, mid pitch',
  Umbriel: 'Male, smooth, lower pitch',
  Vindemiatrix: 'Female, gentle, mid pitch',
  Zephyr: 'Female, bright, mid-high pitch',
  Zubenelgenubi: 'Male, casual, mid-low pitch',
};

export const BUILTIN_FLOW_VOICES: readonly FlowVoiceInfo[] = FLOW_VOICES.map((name) => ({ name, description: BUILTIN_DESCRIPTIONS[name] }));

/** Flow's stock sample for a voice: what its Preview plays when the sample line is empty. */
export function flowVoiceSampleUrl(name: string): string {
  return `https://www.gstatic.com/aitestkitchen/voices/samples/${encodeURIComponent(name)}.wav`;
}

/** The gender at the head of a Flow voice description, lower-cased; null when it names none. */
export function flowVoiceGender(description: string): FlowVoiceGender | null {
  const head = description.split(',')[0]?.trim().toLowerCase();
  return head === 'female' || head === 'male' || head === 'ungendered' ? head : null;
}

export type FlowVoiceGender = 'female' | 'male' | 'ungendered';

/** `GET /flow-voices`. */
export interface FlowVoiceListing {
  /** `flow`: read from Flow's Voices tab at `read_at`; `builtin`: the list seen on 10/12/2026. */
  source: 'flow' | 'builtin';
  read_at: string | null;
  voices: { name: string; gender: FlowVoiceGender | null; description: string; sample_url: string }[];
}

/** `POST /projects/:id/flow-voices/preview`: the cached preview (200), or the job making it (202). */
export type VoicePreviewOutcome =
  | { status: 'ready'; voice: string; key: string; url: string }
  | { status: 'queued'; voice: string; key: string; url: string; job: QueueJob };
