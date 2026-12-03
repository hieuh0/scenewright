#!/usr/bin/env node
/**
 * Claude Code statusline for Scenewright, ported from Flow Kit's
 * scripts/statusline.sh. Configure it in .claude/settings.local.json:
 *
 *   { "statusLine": { "type": "command", "command": "node <repo>/apps/server/dist/statusline/statusline.js" } }
 *
 * It reads Claude's session JSON on stdin (model, context and rate limits)
 * and asks the local API for the active project, its video progress and the
 * job queue. Every request has a short timeout; when the server is down the
 * line just says so. It never prints errors and always exits 0, because a
 * statusline must not get in the way.
 */
import { pathToFileURL } from 'node:url';
import { z } from 'zod';
import { ActiveProjectSchema, QueueStatusSchema, SceneSchema, type ActiveProject, type Orientation, type QueuePause, type Scene } from '@scenewright/shared';

const G = '\x1b[32m';
const V = '\x1b[35m';
const RED = '\x1b[31m';
const R = '\x1b[0m';

export const DEFAULT_TIMEOUT_MS = 800;
const NAME_WIDTH = 15;

export type FetchLike = (url: string, init: { signal: AbortSignal }) => Promise<{ ok: boolean; json: () => Promise<unknown> }>;

/** The part of `GET /queue` the line shows. */
const QueueSnapshotSchema = QueueStatusSchema.pick({ pause: true, extension_connected: true, counts: true });
type QueueSnapshot = z.infer<typeof QueueSnapshotSchema>;

const VideoOrientationSchema = z.object({ orientation: z.enum(['VERTICAL', 'HORIZONTAL']).nullable() });

export interface StatuslineData {
  active: ActiveProject | null;
  /** null when the queue answer was missing or unexpected. */
  queue: QueueSnapshot | null;
  scenes: Scene[] | null;
  videoOrientation: Orientation | null;
}

export function serverBaseUrl(env: Record<string, string | undefined>): string {
  if (env.SCENEWRIGHT_URL) return env.SCENEWRIGHT_URL.replace(/\/+$/, '');
  return `http://127.0.0.1:${env.SCENEWRIGHT_PORT || '8787'}`;
}

async function getJson<S extends z.ZodType>(fetchFn: FetchLike, url: string, schema: S, timeoutMs: number): Promise<z.output<S> | null> {
  try {
    const res = await fetchFn(url, { signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) return null;
    const parsed = schema.safeParse(await res.json());
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/** Collect what the line shows. Returns null when the server is unreachable. */
export async function collect(base: string, fetchFn: FetchLike = fetch, timeoutMs = DEFAULT_TIMEOUT_MS): Promise<StatuslineData | null> {
  const [health, active, queue] = await Promise.all([
    getJson(fetchFn, `${base}/health`, z.object({ status: z.string() }), timeoutMs),
    getJson(fetchFn, `${base}/active-project`, ActiveProjectSchema, timeoutMs),
    getJson(fetchFn, `${base}/queue`, QueueSnapshotSchema, timeoutMs),
  ]);
  if (!health) return null;
  const videoId = active?.video_id;
  const [scenes, video] = videoId
    ? await Promise.all([
        getJson(fetchFn, `${base}/videos/${encodeURIComponent(videoId)}/scenes`, z.array(SceneSchema), timeoutMs),
        getJson(fetchFn, `${base}/videos/${encodeURIComponent(videoId)}`, VideoOrientationSchema, timeoutMs),
      ])
    : [null, null];
  return { active, queue, scenes, videoOrientation: video?.orientation ?? active?.orientation ?? null };
}

const ClaudeSessionSchema = z.object({
  model: z.object({ display_name: z.string() }).partial().optional(),
  context_window: z.object({ used_percentage: z.number() }).partial().optional(),
  rate_limits: z
    .object({
      five_hour: z.object({ used_percentage: z.number() }).partial().optional(),
      seven_day: z.object({ used_percentage: z.number() }).partial().optional(),
    })
    .optional(),
});

/** Model, context and rate-limit usage from Claude Code's stdin JSON, as Flow Kit showed them. */
export function claudeSegment(stdin: string): string {
  if (!stdin.trim()) return '';
  let data: unknown;
  try {
    data = JSON.parse(stdin);
  } catch {
    return '';
  }
  const parsed = ClaudeSessionSchema.safeParse(data);
  const model = parsed.success ? parsed.data.model?.display_name : undefined;
  if (!parsed.success || !model) return '';
  const pct = (n: number | undefined) => `${Math.floor(n ?? 0)}%`;
  const d = parsed.data;
  return `${model} ctx:${G}${pct(d.context_window?.used_percentage)}${R} rl:${G}${pct(d.rate_limits?.five_hour?.used_percentage)}${R}/5h ${G}${pct(d.rate_limits?.seven_day?.used_percentage)}${R}/7d`;
}

function orientationOf(data: StatuslineData): Orientation {
  if (data.videoOrientation) return data.videoOrientation;
  const scenes = data.scenes ?? [];
  return scenes.some((s) => s.horizontal_image_status !== 'PENDING' || s.horizontal_video_status !== 'PENDING') ? 'HORIZONTAL' : 'VERTICAL';
}

function pauseSegment(pause: QueuePause): string {
  const why = [pause.reason, pause.detail?.slice(0, 40)].filter(Boolean).join(': ');
  return `${RED}⏸ PAUSED${why ? ` (${why})` : ''}${R}`;
}

/** The Scenewright part of the line. */
export function scenewrightSegment(data: StatuslineData | null): string {
  if (!data) return `SW: ${RED}down${R}`;
  const parts: string[] = ['SW:'];
  const queue = data.queue;
  if (queue) parts.push(queue.extension_connected ? `ext:${G}ok${R}` : `ext:${V}✗${R}`);
  if (data.active?.project_name) parts.push(data.active.project_name.slice(0, NAME_WIDTH));
  if (data.scenes) {
    const scenes = data.scenes;
    const o = orientationOf(data);
    const prefix = o === 'VERTICAL' ? 'vertical' : 'horizontal';
    const done = (slot: 'image' | 'video') => scenes.filter((s) => s[`${prefix}_${slot}_status`] === 'COMPLETED').length;
    parts.push(`${o === 'VERTICAL' ? 'V' : 'H'} ${scenes.length}sc img:${V}${done('image')}${R} vid:${V}${done('video')}${R}`);
  }
  if (queue) {
    const n = (status: string) => queue.counts[status] ?? 0;
    parts.push(`Q:${V}${n('QUEUED')}${R}→${V}${n('CLAIMED') + n('RUNNING')}${R}${n('FAILED') ? ` ${RED}✗${n('FAILED')}${R}` : ''}`);
    if (queue.pause.paused) parts.push(pauseSegment(queue.pause));
  }
  return parts.join(' ');
}

export function renderLine(claude: string, data: StatuslineData | null): string {
  return `${claude ? `${claude} | ` : ''}${scenewrightSegment(data)}`;
}

/** Longest wait for Claude Code's stdin JSON; only a pipe that never closes reaches it. */
export const STDIN_GUARD_MS = 2000;

/**
 * Read piped stdin to the end. The guard only covers a pipe that stays open
 * without data; it is generous because a busy machine can delay a cold
 * Node start by far more than a short window. A TTY has nothing to read.
 */
export function readStdin(stream: NodeJS.ReadableStream & { isTTY?: boolean } = process.stdin, guardMs = STDIN_GUARD_MS): Promise<string> {
  if (stream.isTTY) return Promise.resolve('');
  return new Promise((resolve) => {
    let text = '';
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      stream.pause();
      resolve(text);
    };
    const timer = setTimeout(finish, guardMs);
    stream.setEncoding('utf8');
    stream.on('data', (chunk: string) => {
      text += chunk;
    });
    stream.once('end', finish);
    stream.once('error', finish);
  });
}

export async function main(): Promise<void> {
  try {
    // Stdin first: starting the HTTP client while the pipe is still being read
    // could starve the read and drop the Claude segment.
    const stdin = await readStdin();
    const data = await collect(serverBaseUrl(process.env));
    process.stdout.write(`${renderLine(claudeSegment(stdin), data)}\n`);
  } catch {
    process.stdout.write(`${scenewrightSegment(null)}\n`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  void main().finally(() => process.exit(0));
}
