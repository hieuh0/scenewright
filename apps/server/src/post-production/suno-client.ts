/**
 * Suno music client for the sunoapi.org API, ported from Flow Kit's
 * services/suno.py. The API key comes from `SUNO_API_KEY` only; it is never
 * written to disk by Scenewright.
 */
export interface SunoConfig {
  apiKey: string;
  baseUrl: string;
  model: string;
  callbackUrl: string;
  pollIntervalMs: number;
  pollTimeoutMs: number;
}

function positiveNumber(raw: string | undefined, fallback: number): number {
  const value = Number(raw);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

export function sunoConfigFromEnv(): SunoConfig {
  const port = process.env.SCENEWRIGHT_PORT || '8787';
  return {
    apiKey: process.env.SUNO_API_KEY ?? '',
    baseUrl: (process.env.SUNO_BASE_URL || 'https://api.sunoapi.org').replace(/\/+$/, ''),
    model: process.env.SUNO_MODEL || 'V4',
    callbackUrl: process.env.SUNO_CALLBACK_URL || `http://127.0.0.1:${port}/music/callback`,
    pollIntervalMs: positiveNumber(process.env.SUNO_POLL_INTERVAL, 5) * 1000,
    pollTimeoutMs: positiveNumber(process.env.SUNO_POLL_TIMEOUT, 600) * 1000,
  };
}

/** Missing key or an error envelope from Suno. */
export class SunoError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = 'SunoError';
  }
}

export class SunoTimeoutError extends Error {
  constructor(taskId: string, timeoutMs: number) {
    super(`Suno task ${taskId} did not complete in ${Math.round(timeoutMs / 1000)}s`);
    this.name = 'SunoTimeoutError';
  }
}

export interface SunoClip {
  id?: string;
  title?: string;
  audioUrl?: string;
  audio_url?: string;
  duration?: number;
  [key: string]: unknown;
}

export interface SunoTask {
  taskId?: string;
  status?: string;
  response?: { sunoData?: SunoClip[]; data?: SunoClip[] } | null;
  [key: string]: unknown;
}

interface Envelope {
  code?: number;
  msg?: string;
  data?: unknown;
}

export interface GenerateParams {
  prompt: string;
  style?: string;
  title?: string;
  instrumental?: boolean;
  model?: string | undefined;
  customMode?: boolean;
}

export interface ExtendParams {
  audioId: string;
  prompt?: string;
  continueAt?: number | undefined;
  model?: string | undefined;
  defaultParamFlag?: boolean;
}

type Fetch = typeof fetch;
type Sleep = (ms: number) => Promise<void>;

const defaultSleep: Sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export class SunoClient {
  constructor(
    readonly config: SunoConfig = sunoConfigFromEnv(),
    private readonly fetchImpl: Fetch = fetch,
    private readonly sleep: Sleep = defaultSleep,
  ) {}

  private requireKey(): void {
    if (!this.config.apiKey) {
      throw new SunoError('SUNO_API_KEY is not set. Get a key at https://sunoapi.org/api-key and export it before starting the server.', 503);
    }
  }

  private async call(method: 'GET' | 'POST', path: string, body?: Record<string, unknown>, query?: Record<string, string>): Promise<unknown> {
    this.requireKey();
    const url = new URL(`${this.config.baseUrl}${path}`);
    for (const [key, value] of Object.entries(query ?? {})) url.searchParams.set(key, value);
    const response = await this.fetchImpl(url, {
      method,
      headers: { Authorization: `Bearer ${this.config.apiKey}`, 'Content-Type': 'application/json' },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(30_000),
    });
    const text = await response.text();
    if (!response.ok) throw new SunoError(`Suno API HTTP ${response.status}: ${text.slice(0, 500)}`, response.status);
    let envelope: Envelope;
    try {
      envelope = JSON.parse(text) as Envelope;
    } catch {
      throw new SunoError(`Suno API returned non-JSON: ${text.slice(0, 200)}`, 502);
    }
    const code = envelope.code ?? 200;
    if (code !== 200) throw new SunoError(`Suno API error ${code}: ${envelope.msg ?? 'unknown'}`, 502);
    return envelope.data;
  }

  private async submit(path: string, payload: Record<string, unknown>): Promise<string> {
    const data = await this.call('POST', path, { ...payload, callBackUrl: this.config.callbackUrl });
    const taskId = (data as { taskId?: unknown } | null)?.taskId;
    if (typeof taskId !== 'string' || !taskId) throw new SunoError('Suno API response has no taskId', 502);
    return taskId;
  }

  /** Custom mode: prompt is lyrics, style is genre tags. Description mode: prompt is prose. */
  generate(params: GenerateParams): Promise<string> {
    const customMode = params.customMode ?? true;
    const payload: Record<string, unknown> = {
      model: params.model || this.config.model,
      instrumental: params.instrumental ?? false,
      customMode,
      prompt: params.prompt,
    };
    if (customMode && params.style) payload.style = params.style;
    if (customMode && params.title) payload.title = params.title;
    return this.submit('/api/v1/generate', payload);
  }

  generateLyrics(prompt: string): Promise<string> {
    return this.submit('/api/v1/lyrics', { prompt });
  }

  extend(params: ExtendParams): Promise<string> {
    const payload: Record<string, unknown> = {
      audioId: params.audioId,
      defaultParamFlag: params.defaultParamFlag ?? true,
      model: params.model || this.config.model,
    };
    if (params.prompt) payload.prompt = params.prompt;
    if (params.continueAt !== undefined) payload.continueAt = params.continueAt;
    return this.submit('/api/v1/generate/extend', payload);
  }

  vocalRemoval(taskId: string, audioId: string): Promise<string> {
    return this.submit('/api/v1/vocal-removal/generate', { taskId, audioId });
  }

  convertToWav(taskId: string, audioId: string): Promise<string> {
    return this.submit('/api/v1/convert-to-wav', { taskId, audioId });
  }

  async getTask(taskId: string): Promise<SunoTask> {
    const data = await this.call('GET', '/api/v1/generate/record-info', undefined, { taskId });
    return (data ?? {}) as SunoTask;
  }

  async getCredits(): Promise<unknown> {
    return this.call('GET', '/api/v1/get-credits');
  }

  /** Poll until SUCCESS; FAILED and timeouts throw. */
  async pollTask(taskId: string): Promise<SunoTask> {
    const deadline = Date.now() + this.config.pollTimeoutMs;
    while (Date.now() < deadline) {
      const task = await this.getTask(taskId);
      if (task.status === 'SUCCESS') return task;
      if (task.status === 'FAILED') throw new SunoError(`Suno task ${taskId} failed`, 502);
      await this.sleep(this.config.pollIntervalMs);
    }
    throw new SunoTimeoutError(taskId, this.config.pollTimeoutMs);
  }

  /** Download one finished clip's audio. */
  async downloadAudio(url: string): Promise<Buffer> {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') throw new SunoError(`Refusing to download ${parsed.protocol} URL`, 400);
    const response = await this.fetchImpl(parsed, { signal: AbortSignal.timeout(120_000) });
    if (!response.ok) throw new SunoError(`Clip download failed: HTTP ${response.status}`, 502);
    return Buffer.from(await response.arrayBuffer());
  }
}

/** Clips of a finished task, whichever key the API used. */
export function taskClips(task: SunoTask): SunoClip[] {
  return task.response?.sunoData ?? task.response?.data ?? [];
}

/** File name for a downloaded clip: `<title>_<id8>.mp3`, filesystem-safe. */
export function clipFileName(clip: SunoClip): string {
  const title = (clip.title ?? 'untitled').replace(/[^\p{L}\p{N}_-]+/gu, '_').slice(0, 50) || 'untitled';
  const id = (clip.id ?? 'unknown').replace(/[^a-zA-Z0-9-]/g, '').slice(0, 8) || 'unknown';
  return `${title}_${id}.mp3`;
}
