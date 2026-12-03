import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { youtubeChannelsDir } from '../config/paths.js';

/**
 * Per-channel publishing rules and upload history, ported from Flow Kit's
 * youtube/upload.py. Files live in ~/.scenewright/youtube/channels/<channel>/.
 */
const TypeRulesSchema = z.object({
  max_per_day: z.number().int().min(1),
  optimal_times: z.array(z.string().regex(/^\d{2}:\d{2}$/)).min(1),
  min_gap_hours: z.number().min(0),
  avoid_hours: z.array(z.number().int().min(0).max(23)),
});

export const ChannelRulesSchema = z.object({
  upload_rules: z
    .object({
      shorts: TypeRulesSchema.default({ max_per_day: 3, optimal_times: ['07:00', '12:00', '17:00'], min_gap_hours: 4, avoid_hours: [0, 1, 2, 3, 4, 5] }),
      long: TypeRulesSchema.default({ max_per_day: 1, optimal_times: ['19:00'], min_gap_hours: 4, avoid_hours: [0, 1, 2, 3, 4, 5] }),
    })
    .default({
      shorts: { max_per_day: 3, optimal_times: ['07:00', '12:00', '17:00'], min_gap_hours: 4, avoid_hours: [0, 1, 2, 3, 4, 5] },
      long: { max_per_day: 1, optimal_times: ['19:00'], min_gap_hours: 4, avoid_hours: [0, 1, 2, 3, 4, 5] },
    }),
  seo: z
    .object({
      niche: z.string().optional(),
      title_max_chars: z.number().int().min(10).max(100).default(65),
      always_include_hashtags: z.array(z.string()).default([]),
      default_tags: z.array(z.string()).default([]),
      default_category: z.string().regex(/^\d{1,3}$/).default('25'),
      hashtag_language: z.string().optional(),
      content_policy: z.object({ ai_disclosure: z.string().optional() }).optional(),
    })
    .default({ title_max_chars: 65, always_include_hashtags: [], default_tags: [], default_category: '25' }),
  channel_name: z.string().optional(),
  /** IANA zone the optimal times and avoid hours are expressed in. */
  timezone: z.string().default('Asia/Ho_Chi_Minh'),
});
export type ChannelRules = z.infer<typeof ChannelRulesSchema>;

export function channelDir(channel: string): string {
  if (!/^[a-zA-Z0-9_-]{1,64}$/.test(channel)) throw new Error(`Invalid channel name: ${channel}`);
  return join(youtubeChannelsDir(), channel);
}

export async function loadChannelRules(channel: string): Promise<ChannelRules> {
  let raw: string;
  try {
    raw = await readFile(join(channelDir(channel), 'channel_rules.json'), 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return ChannelRulesSchema.parse({});
    throw error;
  }
  const parsed = ChannelRulesSchema.safeParse(JSON.parse(raw));
  if (!parsed.success) throw new Error(`channel_rules.json for ${channel} is invalid: ${parsed.error.message}`);
  return parsed.data;
}

export interface UploadHistoryEntry {
  youtube_id: string;
  title: string;
  video_path: string;
  is_short: boolean;
  privacy_status: string;
  schedule_at: string | null;
  uploaded_at: string;
}

export async function loadUploadHistory(channel: string): Promise<UploadHistoryEntry[]> {
  try {
    const value = JSON.parse(await readFile(join(channelDir(channel), 'upload_history.json'), 'utf8')) as unknown;
    return Array.isArray(value) ? (value as UploadHistoryEntry[]) : [];
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
}

export async function appendUploadHistory(channel: string, entry: UploadHistoryEntry): Promise<void> {
  const dir = channelDir(channel);
  await mkdir(dir, { recursive: true });
  const history = await loadUploadHistory(channel);
  history.push(entry);
  await writeFile(join(dir, 'upload_history.json'), `${JSON.stringify(history, null, 2)}\n`, 'utf8');
}

interface ZonedParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
}

/** Wall-clock parts of an instant in an IANA zone. */
export function zonedParts(date: Date, timeZone: string): ZonedParts {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).formatToParts(date);
  const get = (type: string): number => Number(parts.find((p) => p.type === type)?.value);
  return { year: get('year'), month: get('month'), day: get('day'), hour: get('hour'), minute: get('minute') };
}

/** The instant at which the zone's wall clock shows the given time. */
export function zonedTimeToUtc(year: number, month: number, day: number, hour: number, minute: number, timeZone: string): Date {
  const wall = Date.UTC(year, month - 1, day, hour, minute);
  let guess = wall;
  // Two passes settle the offset, including across a DST change.
  for (let i = 0; i < 2; i += 1) {
    const p = zonedParts(new Date(guess), timeZone);
    const shown = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute);
    guess += wall - shown;
  }
  return new Date(guess);
}

function dayKey(date: Date, timeZone: string): string {
  const p = zonedParts(date, timeZone);
  return `${p.year}-${p.month}-${p.day}`;
}

/**
 * Check a scheduled time against the channel's rules: uploads per day, the
 * gap to every other upload, and avoided hours. Days and hours are counted in
 * the channel's time zone (Flow Kit counted them in UTC by mistake).
 */
export function validateSchedule(rules: ChannelRules, history: readonly UploadHistoryEntry[], at: Date, isShort: boolean): { ok: boolean; reason: string } {
  const type = isShort ? rules.upload_rules.shorts : rules.upload_rules.long;
  const label = isShort ? 'shorts' : 'long videos';
  const tz = rules.timezone;
  const when = (entry: UploadHistoryEntry): Date => new Date(entry.schedule_at ?? entry.uploaded_at);

  const sameDay = history.filter((h) => h.is_short === isShort && dayKey(when(h), tz) === dayKey(at, tz)).length;
  if (sameDay >= type.max_per_day) return { ok: false, reason: `Max ${type.max_per_day} ${label}/day reached for that day` };

  const gapMs = type.min_gap_hours * 3600 * 1000;
  for (const entry of history) {
    if (Math.abs(at.getTime() - when(entry).getTime()) < gapMs) {
      return { ok: false, reason: `Less than ${type.min_gap_hours}h from the upload at ${when(entry).toISOString()}` };
    }
  }
  const hour = zonedParts(at, tz).hour;
  if (type.avoid_hours.includes(hour)) return { ok: false, reason: `${hour}:00 (${tz}) is in avoid_hours` };
  return { ok: true, reason: 'OK' };
}

/** The next `count` valid slots at the channel's optimal times, starting after `from`. */
export function autoSchedule(rules: ChannelRules, history: readonly UploadHistoryEntry[], count: number, isShort: boolean, from: Date = new Date()): string[] {
  const type = isShort ? rules.upload_rules.shorts : rules.upload_rules.long;
  const tz = rules.timezone;
  const planned: UploadHistoryEntry[] = [...history];
  const slots: string[] = [];
  const start = zonedParts(from, tz);
  for (let offset = 0; offset < 60 && slots.length < count; offset += 1) {
    const day = new Date(Date.UTC(start.year, start.month - 1, start.day + offset));
    for (const time of type.optimal_times) {
      const [hh = 0, mm = 0] = time.split(':').map(Number);
      const candidate = zonedTimeToUtc(day.getUTCFullYear(), day.getUTCMonth() + 1, day.getUTCDate(), hh, mm, tz);
      if (candidate <= from || !validateSchedule(rules, planned, candidate, isShort).ok) continue;
      slots.push(candidate.toISOString());
      planned.push({ youtube_id: '', title: '', video_path: '', is_short: isShort, privacy_status: 'private', schedule_at: candidate.toISOString(), uploaded_at: candidate.toISOString() });
      if (slots.length === count) break;
    }
  }
  return slots;
}
