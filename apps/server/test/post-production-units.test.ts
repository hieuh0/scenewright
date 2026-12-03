import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildCrossfadeFilter, computeCut, concatListLine, groupChainSegments } from '../src/post-production/clip-ops.js';
import { buildCues, toSrt, toVtt, wrapSubtitleText } from '../src/post-production/subtitles.js';
import { SunoClient, SunoError, SunoTimeoutError, clipFileName, type SunoConfig } from '../src/post-production/suno-client.js';
import { overlayLines, overlayWindow } from '../src/post-production/text-overlays.js';
import { buildTtsInvocation, TtsEngine, TtsUnavailableError, type TtsConfig } from '../src/post-production/tts.js';
import { VoiceService, VoiceTemplateStore } from '../src/post-production/voice.js';
import type { ProcessRunner } from '../src/media/process.js';
import { textLayerSvg } from '../src/media/text-layer.js';
import { createTestApp, json } from './helpers.js';
import { cleanupTempDirs, makeTone, tempDir } from './media-helpers.js';

afterAll(cleanupTempDirs);

describe('cuts, chains and crossfades', () => {
  it('cuts to narration plus buffer, never past the clip', () => {
    expect(computeCut(8, 1, 5.86, 0.5)).toBe(6.36);
    expect(computeCut(8, 1, 6.9, 0.5)).toBe(7);
    expect(computeCut(8, 1, null, 0.5)).toBe(7);
    expect(() => computeCut(0.5, 1, null, 0.5)).toThrow(/shorter/);
  });

  it('groups CONTINUATION scenes with the scene before them', () => {
    const types = ['ROOT', 'CONTINUATION', 'CONTINUATION', 'ROOT', 'INSERT', 'CONTINUATION'].map((chain_type) => ({ chain_type }));
    expect(groupChainSegments(types)).toEqual([[0, 1, 2], [3], [4, 5]]);
  });

  it('chains xfade and acrossfade with cumulative offsets', () => {
    const { filter, starts } = buildCrossfadeFilter([3, 4, 2], 0.5);
    expect(filter).toBe(
      '[0:v][1:v]xfade=transition=fade:duration=0.5:offset=2.5[v1];[v1][2:v]xfade=transition=fade:duration=0.5:offset=6[vout];' +
        '[0:a][1:a]acrossfade=d=0.5[a1];[a1][2:a]acrossfade=d=0.5[aout]',
    );
    expect(starts).toEqual([0, 2.5, 6]);
    expect(() => buildCrossfadeFilter([0.4, 3], 0.5)).toThrow(/too short/);
  });

  it('escapes quotes in concat list entries', () => {
    expect(concatListLine("/out/it's here.mp4")).toBe("file '/out/it'\\''s here.mp4'");
  });
});

describe('subtitles', () => {
  it('wraps to at most two lines of 42 characters', () => {
    const text = 'Hai mươi lăm người lính đã hy sinh trong chiến dịch kéo dài suốt ba ngày đêm ở Tapalpa';
    const wrapped = wrapSubtitleText(text);
    const lines = wrapped.split('\n');
    expect(lines).toHaveLength(2);
    expect(lines.every((line) => line.length <= 42)).toBe(true);
  });

  it('times cues from scene starts and writes SRT and WebVTT', () => {
    const cues = buildCues(
      [
        { start: 0, duration: 6.36, text: 'First line.' },
        { start: 6.36, duration: 7, text: null },
        { start: 13.36, duration: 1.5, text: 'Short.' },
      ],
      0.5,
    );
    expect(cues.map((c) => [c.start, c.end])).toEqual([[0, 5.86], [13.36, 14.86]]);
    expect(toSrt(cues)).toBe('1\n00:00:00,000 --> 00:00:05,860\nFirst line.\n\n2\n00:00:13,360 --> 00:00:14,860\nShort.\n');
    expect(toVtt(cues).startsWith('WEBVTT\n\n1\n00:00:00.000 --> 00:00:05.860\nFirst line.\n')).toBe(true);
  });
});

describe('text overlays', () => {
  it('uses Flow Kit sizes at 1080p and doubles them at 4K, cycling alignment', () => {
    const items = [{ text: '22 tháng 2, 2026', style: 'date' as const }, { text: '$15,000,000', style: 'cost' as const }];
    const hd = overlayLines(items, 0, { width: 1920, height: 1080 });
    expect(hd.map((l) => [l.fontSize, l.fill, l.anchor, l.x])).toEqual([[39, '#00FFFF', 'start', 40], [42, '#FFD700', 'start', 40]]);
    const uhd = overlayLines(items, 4, { width: 2160, height: 3840 });
    expect(uhd.map((l) => [l.fontSize, l.anchor])).toEqual([[78, 'middle'], [84, 'middle']]);
    expect(overlayLines(items, 2, { width: 1920, height: 1080 })[0]?.x).toBe(1880);
    expect(overlayWindow(6.36)).toEqual({ start: 0.5, end: 5.86 });
  });

  it('escapes text into SVG and rejects unsafe colours', () => {
    const svg = textLayerSvg(100, 50, [{ text: 'A & <B>', x: 1, y: 2, anchor: 'start', fontSize: 10, fill: '#FFFFFF' }]);
    expect(svg).toContain('A &amp; &lt;B&gt;');
    expect(() => textLayerSvg(10, 10, [{ text: 'x', x: 0, y: 0, anchor: 'start', fontSize: 10, fill: 'red" onload="x' }])).toThrow(/colour/);
  });
});

describe('OmniVoice TTS', () => {
  const config: TtsConfig = { pythonBin: 'python3.10', model: 'k2-fsa/OmniVoice', device: 'cpu', sampleRate: 24000 };

  it('builds `python3.10 -c <script> <json>` with the voice settings', () => {
    const inv = buildTtsInvocation(config, [{ id: 'a', text: 'Xin chào', output: '/out/a.wav' }], { refAudio: '/t/v.wav', refText: 'mẫu', speed: 1.1 });
    expect(inv.command).toBe('python3.10');
    expect(inv.args[0]).toBe('-c');
    expect(inv.args[1]).toContain('from omnivoice import OmniVoice');
    expect(inv.args[1]).toContain('TAIL_PAD_S = 0.4');
    expect(JSON.parse(inv.args[2] ?? '')).toEqual({
      model: 'k2-fsa/OmniVoice',
      device: 'cpu',
      sample_rate: 24000,
      speed: 1.1,
      items: [{ id: 'a', text: 'Xin chào', output: '/out/a.wav' }],
      ref_audio: '/t/v.wav',
      ref_text: 'mẫu',
    });
    expect(inv.timeoutMs).toBe(225_000);
  });

  it('explains a missing interpreter (python3.10 is not installed here)', async () => {
    const engine = new TtsEngine({ ...config, pythonBin: 'python3.10-definitely-missing' });
    const out = tempDir('sw-tts-');
    await expect(engine.speak('hello', join(out, 'a.wav'), {})).rejects.toThrow(TtsUnavailableError);
    await expect(engine.speak('hello', join(out, 'a.wav'), {})).rejects.toThrow(/TTS_PYTHON_BIN/);
  });

  it('parses per-item batch results and surfaces Python failures', async () => {
    const ok: ProcessRunner = () => Promise.resolve({ code: 0, stdout: 'loading...\n[{"id":"a","ok":true,"path":"/o/a.wav","duration":2.1},{"id":"b","ok":false,"error":"OOM"}]\n', stderr: '' });
    const engine = new TtsEngine(config, ok);
    const results = await engine.speakBatch([{ id: 'a', text: 'x', output: join(tempDir('sw-tts-'), 'a.wav') }], {});
    expect(results).toEqual([{ id: 'a', ok: true, path: '/o/a.wav', duration: 2.1 }, { id: 'b', ok: false, error: 'OOM' }]);
    const crash: ProcessRunner = () => Promise.resolve({ code: 1, stdout: '', stderr: 'ModuleNotFoundError: No module named omnivoice' });
    await expect(new TtsEngine(config, crash).speak('x', join(tempDir('sw-tts-'), 'a.wav'), {})).rejects.toThrow(/omnivoice/);
  });

  it('imports an existing recording as a voice template with its transcript', async () => {
    const dir = tempDir('sw-voice-');
    const wav = await makeTone(join(dir, 'vi_male_narrator.wav'), 3, 300);
    const store = new VoiceTemplateStore(join(dir, 'templates'));
    const voices = new VoiceService(new TtsEngine({ ...config, pythonBin: 'missing-python' }), store);
    const template = await voices.importTemplate({ name: 'vi_male_narrator', audio_path: wav, ref_text: 'Xin chào các bạn' });
    expect(template).toMatchObject({ name: 'vi_male_narrator', text: 'Xin chào các bạn', source: 'imported' });
    expect(template.duration).toBeCloseTo(3, 1);
    expect(existsSync(template.audio_path)).toBe(true);
    expect(await store.list()).toHaveLength(1);
    // Transcription needs the TTS interpreter (faster-whisper); it is missing here.
    await expect(voices.importTemplate({ name: 'auto', audio_path: wav, transcribe: true })).rejects.toThrow(TtsUnavailableError);
    expect(await store.remove('vi_male_narrator')).toBe(true);
    expect(existsSync(template.audio_path)).toBe(false);
  });
});

describe('TTS and music routes without the external tools', () => {
  let app: FastifyInstance;
  const saved = { python: process.env.TTS_PYTHON_BIN, key: process.env.SUNO_API_KEY, home: process.env.SCENEWRIGHT_HOME };

  beforeEach(() => {
    process.env.TTS_PYTHON_BIN = 'python3.10-definitely-missing';
    delete process.env.SUNO_API_KEY;
    process.env.SCENEWRIGHT_HOME = tempDir('sw-routes-');
    app = createTestApp();
  });

  afterEach(async () => {
    await app.close();
    for (const [key, value] of [['TTS_PYTHON_BIN', saved.python], ['SUNO_API_KEY', saved.key], ['SCENEWRIGHT_HOME', saved.home]] as const) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  it('answers 503 with the reason when the interpreter is missing', async () => {
    const response = await app.inject({ method: 'POST', url: '/tts/generate', payload: { text: 'hello' } });
    expect(response.statusCode).toBe(503);
    expect((JSON.parse(response.body) as { error: string }).error).toMatch(/python3.10-definitely-missing/);
  });

  it('answers 503 when SUNO_API_KEY is not configured', async () => {
    const response = await app.inject({ method: 'POST', url: '/music/generate', payload: { prompt: 'calm piano', custom_mode: false } });
    expect(response.statusCode).toBe(503);
    expect((JSON.parse(response.body) as { error: string }).error).toMatch(/SUNO_API_KEY/);
  });

  it('validates voice template names and lists none initially', async () => {
    expect(json<unknown[]>(await app.inject({ method: 'GET', url: '/tts/templates' }), 200)).toEqual([]);
    expect((await app.inject({ method: 'GET', url: '/tts/templates/..%2Fetc' })).statusCode).toBe(400);
  });
});

describe('Suno client', () => {
  const config: SunoConfig = { apiKey: 'test-key', baseUrl: 'https://suno.test', model: 'V4', callbackUrl: 'http://127.0.0.1:8787/music/callback', pollIntervalMs: 1, pollTimeoutMs: 50 };

  function fakeFetch(responses: unknown[], calls: { url: string; init: RequestInit | undefined }[]): typeof fetch {
    return ((url: URL | string, init?: RequestInit) => {
      calls.push({ url: String(url), init });
      const body = responses.shift();
      return Promise.resolve(new Response(JSON.stringify(body), { status: 200 }));
    }) as typeof fetch;
  }

  it('submits a custom-mode generation with the callback and bearer key', async () => {
    const calls: { url: string; init: RequestInit | undefined }[] = [];
    const client = new SunoClient(config, fakeFetch([{ code: 200, data: { taskId: 't-1' } }], calls));
    expect(await client.generate({ prompt: '[Verse] ...', style: 'lo-fi', title: 'Night' })).toBe('t-1');
    expect(calls[0]?.url).toBe('https://suno.test/api/v1/generate');
    expect(JSON.parse(calls[0]?.init?.body as string)).toEqual({
      model: 'V4', instrumental: false, customMode: true, prompt: '[Verse] ...', style: 'lo-fi', title: 'Night', callBackUrl: 'http://127.0.0.1:8787/music/callback',
    });
    expect((calls[0]?.init?.headers as Record<string, string>).Authorization).toBe('Bearer test-key');
  });

  it('polls until SUCCESS, and fails on FAILED, error envelopes and timeouts', async () => {
    const calls: { url: string; init: RequestInit | undefined }[] = [];
    const done = await new SunoClient(config, fakeFetch([{ code: 200, data: { status: 'PENDING' } }, { code: 200, data: { status: 'SUCCESS', response: { sunoData: [{ id: 'c1' }] } } }], calls), () => Promise.resolve()).pollTask('t-1');
    expect(done.status).toBe('SUCCESS');
    expect(calls[0]?.url).toBe('https://suno.test/api/v1/generate/record-info?taskId=t-1');
    await expect(new SunoClient(config, fakeFetch([{ code: 200, data: { status: 'FAILED' } }], [])).pollTask('t')).rejects.toThrow(/failed/);
    await expect(new SunoClient(config, fakeFetch([{ code: 429, msg: 'quota' }], [])).getCredits()).rejects.toThrow(SunoError);
    const pending = Array.from({ length: 1000 }, () => ({ code: 200, data: { status: 'PENDING' } }));
    await expect(new SunoClient(config, fakeFetch(pending, []), () => new Promise((r) => setTimeout(r, 5))).pollTask('t')).rejects.toThrow(SunoTimeoutError);
  });

  it('names downloaded clips safely', () => {
    expect(clipFileName({ id: 'abcdef1234', title: 'Đêm / bão ../x' })).toBe('Đêm_bão_x_abcdef12.mp3');
  });
});
