import { mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import { CommandNotFoundError, runProcess, tail, type ProcessRunner } from '../media/process.js';

/**
 * OmniVoice text-to-speech through a Python child process, as Flow Kit's
 * services/tts.py does: OmniVoice needs torch on Python 3.10, which stays out
 * of the Node process. `TTS_PYTHON_BIN` selects the interpreter.
 */
export interface TtsConfig {
  pythonBin: string;
  model: string;
  /** MPS produces gibberish with OmniVoice; CPU with fp32 works. */
  device: string;
  sampleRate: number;
}

export function ttsConfigFromEnv(): TtsConfig {
  const sampleRate = Number(process.env.TTS_SAMPLE_RATE ?? '24000');
  return {
    pythonBin: process.env.TTS_PYTHON_BIN || (process.platform === 'win32' ? 'python' : 'python3.10'),
    model: process.env.TTS_MODEL || 'k2-fsa/OmniVoice',
    device: process.env.TTS_DEVICE || 'cpu',
    sampleRate: Number.isInteger(sampleRate) && sampleRate > 0 ? sampleRate : 24000,
  };
}

/** The configured interpreter is missing; TTS cannot run on this machine. */
export class TtsUnavailableError extends Error {
  constructor(pythonBin: string) {
    super(
      `TTS interpreter "${pythonBin}" was not found. Install Python 3.10 with omnivoice, torch and torchaudio, ` +
        'or point TTS_PYTHON_BIN at an interpreter that has them.',
    );
    this.name = 'TtsUnavailableError';
  }
}

export class TtsFailedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TtsFailedError';
  }
}

/**
 * OmniVoice returns 1-D arrays and stops on the last voiced sample. Turn the
 * item into a 2-D tensor, fade the last 60 ms and append 400 ms of silence so
 * a cut at narration end leaves a breath instead of clipping the vowel.
 */
const TO_WAV_TENSOR = `
TAIL_FADE_S = 0.06
TAIL_PAD_S = 0.4
def _to_wav_tensor(item, sample_rate):
    w = item if isinstance(item, torch.Tensor) else torch.as_tensor(item)
    w = w.detach().cpu().float()
    w = w.unsqueeze(0) if w.ndim == 1 else w
    n = w.shape[1]
    fade = min(int(TAIL_FADE_S * sample_rate), n)
    if fade > 0:
        w = w.clone()
        w[:, n - fade:] *= torch.linspace(1.0, 0.0, fade)
    pad = torch.zeros(w.shape[0], int(TAIL_PAD_S * sample_rate))
    return torch.cat([w, pad], dim=1)
`;

const VOICE_KWARGS = `
def _voice_kwargs(args, text):
    kwargs = {"text": text}
    if args.get("ref_audio") and args.get("ref_text"):
        kwargs["ref_audio"] = args["ref_audio"]
        kwargs["ref_text"] = args["ref_text"]
    elif args.get("instruct"):
        kwargs["instruct"] = args["instruct"]
    if args.get("speed") and args["speed"] != 1.0:
        kwargs["speed"] = args["speed"]
    return kwargs
`;

/** Loads the model once and speaks every item; one JSON result line per run. */
export const TTS_BATCH_SCRIPT = `
import sys, json, torch, torchaudio
from pathlib import Path
args = json.loads(sys.argv[1])
from omnivoice import OmniVoice
${TO_WAV_TENSOR}
${VOICE_KWARGS}
model = OmniVoice.from_pretrained(args["model"], device_map=args.get("device", "cpu"), dtype=torch.float32)
results = []
for item in args["items"]:
    try:
        audio = model.generate(**_voice_kwargs(args, item["text"]))
        Path(item["output"]).parent.mkdir(parents=True, exist_ok=True)
        torchaudio.save(item["output"], _to_wav_tensor(audio[0], args["sample_rate"]), args["sample_rate"])
        info = torchaudio.info(item["output"])
        results.append({"id": item["id"], "ok": True, "path": item["output"], "duration": info.num_frames / info.sample_rate})
    except Exception as e:
        results.append({"id": item["id"], "ok": False, "error": str(e)})
print(json.dumps(results))
`;

/** faster-whisper transcription for voice import (large-v3 on CPU, about a minute). */
export const TRANSCRIBE_SCRIPT = `
import sys, json
args = json.loads(sys.argv[1])
from faster_whisper import WhisperModel
model = WhisperModel(args.get("model", "large-v3"), device="cpu")
segments, info = model.transcribe(args["audio"], beam_size=5)
text = " ".join(seg.text.strip() for seg in segments).strip()
print(json.dumps({"ok": True, "text": text, "language": info.language, "probability": info.language_probability}))
`;

export interface VoiceOptions {
  instruct?: string | undefined;
  refAudio?: string | undefined;
  refText?: string | undefined;
  speed?: number | undefined;
}

export interface TtsItem {
  id: string;
  text: string;
  output: string;
}

export interface TtsItemResult {
  id: string;
  ok: boolean;
  path?: string;
  duration?: number;
  error?: string;
}

export interface TtsInvocation {
  command: string;
  args: string[];
  timeoutMs: number;
}

/** The exact child-process call for a batch: `<python> -c <script> <json>`. */
export function buildTtsInvocation(config: TtsConfig, items: readonly TtsItem[], voice: VoiceOptions): TtsInvocation {
  const payload: Record<string, unknown> = {
    model: config.model,
    device: config.device,
    sample_rate: config.sampleRate,
    speed: voice.speed ?? 1,
    items,
  };
  if (voice.instruct) payload.instruct = voice.instruct;
  if (voice.refAudio) payload.ref_audio = voice.refAudio;
  if (voice.refText) payload.ref_text = voice.refText;
  return {
    command: config.pythonBin,
    args: ['-c', TTS_BATCH_SCRIPT, JSON.stringify(payload)],
    // About 180s to load the model, then about 45s per item (Flow Kit's measurement).
    timeoutMs: (180 + items.length * 45) * 1000,
  };
}

/** Last stdout line as JSON; the scripts print exactly one result line. */
export function parseLastJsonLine(stdout: string): unknown {
  const line = stdout.trim().split('\n').at(-1);
  if (!line) throw new TtsFailedError('Python produced no output');
  try {
    return JSON.parse(line) as unknown;
  } catch {
    throw new TtsFailedError(`Unreadable Python output: ${tail(stdout, 300)}`);
  }
}

function isItemResult(value: unknown): value is TtsItemResult {
  return typeof value === 'object' && value !== null && typeof (value as { id?: unknown }).id === 'string' && typeof (value as { ok?: unknown }).ok === 'boolean';
}

async function runPython(runner: ProcessRunner, invocation: TtsInvocation, pythonBin: string): Promise<string> {
  let result;
  try {
    result = await runner(invocation.command, invocation.args, { timeoutMs: invocation.timeoutMs });
  } catch (error) {
    if (error instanceof CommandNotFoundError) throw new TtsUnavailableError(pythonBin);
    throw error;
  }
  if (result.code !== 0) throw new TtsFailedError(`Python exited ${result.code}: ${tail(result.stderr) || 'no output'}`);
  return result.stdout;
}

export class TtsEngine {
  constructor(
    readonly config: TtsConfig = ttsConfigFromEnv(),
    private readonly runner: ProcessRunner = runProcess,
  ) {}

  /** Speak every item in one model load. Per-item failures are reported, not thrown. */
  async speakBatch(items: readonly TtsItem[], voice: VoiceOptions): Promise<TtsItemResult[]> {
    if (items.length === 0) return [];
    await Promise.all(items.map((item) => mkdir(dirname(item.output), { recursive: true })));
    const stdout = await runPython(this.runner, buildTtsInvocation(this.config, items, voice), this.config.pythonBin);
    const parsed = parseLastJsonLine(stdout);
    if (!Array.isArray(parsed) || !parsed.every(isItemResult)) {
      throw new TtsFailedError(`Unexpected TTS result: ${tail(stdout, 300)}`);
    }
    return parsed;
  }

  /** Speak one text; throws when it fails. */
  async speak(text: string, output: string, voice: VoiceOptions): Promise<{ path: string; duration: number | null }> {
    const [result] = await this.speakBatch([{ id: 'single', text, output }], voice);
    if (!result?.ok || !result.path) throw new TtsFailedError(`TTS failed: ${result?.error ?? 'no result'}`);
    return { path: result.path, duration: result.duration ?? null };
  }

  /** Transcribe a recording with faster-whisper in the same interpreter. */
  async transcribe(audioPath: string): Promise<string> {
    const invocation = {
      command: this.config.pythonBin,
      args: ['-c', TRANSCRIBE_SCRIPT, JSON.stringify({ audio: audioPath, model: process.env.WHISPER_MODEL || 'large-v3' })],
      timeoutMs: 10 * 60 * 1000,
    };
    const parsed = parseLastJsonLine(await runPython(this.runner, invocation, this.config.pythonBin));
    const text = (parsed as { text?: unknown }).text;
    if (typeof text !== 'string' || text.trim() === '') throw new TtsFailedError('Transcription returned no text');
    return text.trim();
  }
}
