import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import type { Database } from 'better-sqlite3';
import {
  BUILTIN_FLOW_VOICES,
  FlowVoiceInfoSchema,
  VOICE_PREVIEW_TEXT_MAX,
  flowVoiceGender,
  flowVoiceSampleUrl,
  type FlowVoiceInfo,
  type Project,
  type QueueJob,
} from '@scenewright/shared';
import { voicePreviewsDir } from '../config/paths.js';
import { nowIso } from '../db/database.js';
import { HttpError } from '../http/errors.js';
import { getState, setState } from '../repositories/app-state-repository.js';
import { openJobsOfKind } from '../repositories/queue-job-repository.js';
import { parseJobExtra } from '../queue/job-extra.js';
import { createRequestAndJob } from './job-factory.js';

const CATALOG_KEY = 'flow_voices';

const StoredCatalogSchema = z.object({ voices: z.array(FlowVoiceInfoSchema).min(1), read_at: z.string() });

export const VoicePreviewRequestSchema = z.strictObject({
  voice: z.string().trim().min(1).max(60),
  /** The line Flow speaks; its "Sample dialogue" box takes 120 characters. */
  text: z.string().trim().min(1).max(VOICE_PREVIEW_TEXT_MAX),
  /** Flow's "Customize performance": how the voice performs the line. */
  style: z.string().trim().min(1).max(500).optional(),
});
export type VoicePreviewRequest = z.output<typeof VoicePreviewRequestSchema>;

export interface FlowVoiceListing {
  /** `flow`: read from Flow's Voices tab at `read_at`; `builtin`: the list seen on 10/12/2026. */
  source: 'flow' | 'builtin';
  read_at: string | null;
  voices: { name: string; gender: 'female' | 'male' | 'ungendered' | null; description: string; sample_url: string }[];
}

function storedCatalog(db: Database): z.infer<typeof StoredCatalogSchema> | null {
  const raw = getState(db, CATALOG_KEY);
  if (!raw) return null;
  try {
    const parsed = StoredCatalogSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/** The voices Flow offers: the last list the extension read, else the built-in one. */
export function listFlowVoices(db: Database): FlowVoiceListing {
  const stored = storedCatalog(db);
  const voices = stored?.voices ?? BUILTIN_FLOW_VOICES;
  return {
    source: stored ? 'flow' : 'builtin',
    read_at: stored?.read_at ?? null,
    voices: voices.map((voice) => ({
      name: voice.name,
      gender: flowVoiceGender(voice.description),
      description: voice.description,
      sample_url: flowVoiceSampleUrl(voice.name),
    })),
  };
}

export function saveFlowVoices(db: Database, voices: readonly FlowVoiceInfo[]): void {
  setState(db, CATALOG_KEY, JSON.stringify({ voices, read_at: nowIso() }));
}

/** Previews are cached by voice, line and style: the same request plays the same file. */
export function voicePreviewKey(input: { voice: string; text: string; style?: string | null }): string {
  return createHash('sha256')
    .update(JSON.stringify([input.voice, input.text, input.style ?? null]))
    .digest('hex')
    .slice(0, 24);
}

const PREVIEW_KEY = /^[0-9a-f]{24}$/;
const AUDIO_EXTENSIONS: Readonly<Record<string, string>> = {
  'audio/wav': '.wav',
  'audio/x-wav': '.wav',
  'audio/wave': '.wav',
  'audio/mpeg': '.mp3',
};

/** The cached preview file for a key, or null. */
export function voicePreviewPath(key: string): string | null {
  if (!PREVIEW_KEY.test(key)) return null;
  for (const ext of new Set(Object.values(AUDIO_EXTENSIONS))) {
    const path = join(voicePreviewsDir(), `${key}${ext}`);
    if (existsSync(path)) return path;
  }
  return null;
}

export function voicePreviewUrl(key: string): string {
  return `/flow-voices/previews/${key}`;
}

function knownVoice(db: Database, name: string): string {
  const match = listFlowVoices(db).voices.find((voice) => voice.name.toLowerCase() === name.toLowerCase());
  if (!match) throw new HttpError(400, `Unknown Flow voice "${name}"; GET /flow-voices lists them`);
  return match.name;
}

function queueVoiceJob(db: Database, project: Project, preview: { name: string; text: string; style: string | null; key: string } | null): QueueJob {
  return createRequestAndJob(db, {
    request: null,
    kind: 'voice',
    driver: 'click',
    prompt: preview?.text ?? '',
    orientation: null,
    project_id: project.id,
    extra: { voice: { preview } },
  });
}

/** Queue a job that reads Flow's voices again; an open voice job already does, so it is reused. */
export function queueVoiceRefresh(db: Database, project: Project): QueueJob {
  return openJobsOfKind(db, 'voice')[0] ?? queueVoiceJob(db, project, null);
}

export type VoicePreviewOutcome =
  | { status: 'ready'; voice: string; key: string; url: string }
  | { status: 'queued'; voice: string; key: string; url: string; job: QueueJob };

/**
 * A preview of `voice` speaking `text`: the cached file when there is one,
 * else the open job making it, else a new `voice` job.
 */
export function queueVoicePreview(db: Database, project: Project, input: VoicePreviewRequest): VoicePreviewOutcome {
  const voice = knownVoice(db, input.voice);
  const style = input.style ?? null;
  const key = voicePreviewKey({ voice, text: input.text, style });
  const url = voicePreviewUrl(key);
  if (voicePreviewPath(key)) return { status: 'ready', voice, key, url };
  const open = openJobsOfKind(db, 'voice').find((job) => parseJobExtra(job.extra)?.voice?.preview?.key === key);
  const job = open ?? queueVoiceJob(db, project, { name: voice, text: input.text, style, key });
  return { status: 'queued', voice, key, url, job };
}

/** Store a preview Flow played; returns its path. Refuses audio that is not WAV or MP3. */
export async function storeVoicePreview(key: string, mime: string, audio: Buffer): Promise<string> {
  const ext = AUDIO_EXTENSIONS[mime.split(';')[0]!.trim().toLowerCase()];
  if (!ext) throw new Error(`Flow played a preview of type ${mime}; expected WAV or MP3`);
  const isWav = audio.subarray(0, 4).toString('latin1') === 'RIFF' && audio.subarray(8, 12).toString('latin1') === 'WAVE';
  if (ext === '.wav' && !isWav) throw new Error('The preview is not a WAV file');
  await mkdir(voicePreviewsDir(), { recursive: true });
  const path = join(voicePreviewsDir(), `${key}${ext}`);
  const partial = `${path}.part`;
  await writeFile(partial, audio);
  await rename(partial, path);
  return path;
}
