---
name: sw-gen-tts-template
description: Create a reusable OmniVoice voice template (a designed voice plus its transcript) so every scene's narration sounds like the same narrator; use it before /sw-gen-narrator.
---

# sw-gen-tts-template — Generate Voice Template

Create a reusable voice template for consistent narration across all scenes.

**IMPORTANT:** Always create a voice template BEFORE narrating scenes. Without a template, each scene
generates with a slightly different voice. With a template, voice cloning keeps every scene
consistent.

Narration runs on the Scenewright server with **OmniVoice**, in a local Python child process.
It does not use Flow or the generation queue.

## Prerequisites

- Scenewright server running: `curl -s http://127.0.0.1:8787/health`
- OmniVoice installed in a Python 3.10 environment the server can run (see below)

### Installing OmniVoice

OmniVoice is a multilingual zero-shot TTS model (600+ languages) with voice cloning
(the k2-fsa OmniVoice project; model `k2-fsa/OmniVoice` on Hugging Face).

**Step 1 — Install PyTorch** (in a fresh Python 3.10 venv recommended):

```bash
# macOS Apple Silicon (CPU — recommended, MPS produces gibberish)
pip install torch==2.8.0 torchaudio==2.8.0

# Linux / WSL with NVIDIA GPU: the CUDA 12.8 builds (torch==2.8.0+cu128, torchaudio==2.8.0+cu128)
# from PyTorch's cu128 wheel index (pytorch.org lists the exact pip command)

# Linux / WSL CPU-only
pip install torch==2.8.0 torchaudio==2.8.0
```

**Step 2 — Install OmniVoice:**

```bash
pip install omnivoice
```

(For `/sw-import-voice` auto-transcription, also `pip install faster-whisper` in the same environment.)

**Step 3 — Point Scenewright at that Python.** The server runs `python3.10` by default (`python` on
Windows). If OmniVoice lives in another interpreter or venv, set it before starting the server:

```bash
export TTS_PYTHON_BIN=/path/to/omnivoice-venv/bin/python3
```

Other settings (optional): `TTS_MODEL` (default `k2-fsa/OmniVoice`), `TTS_DEVICE` (default `cpu`),
`TTS_SAMPLE_RATE` (default `24000`).

**Verify installation:**
```bash
python3.10 -c "from omnivoice import OmniVoice; print('OK')"
```

**Hugging Face mirror** (if the model download is slow):
```bash
export HF_ENDPOINT="https://hf-mirror.com"
```

If the interpreter is missing, TTS calls answer 503; if OmniVoice fails, 502 with the Python error.

## Workflow

### Step 1: Create Voice Template

**IMPORTANT:** Always use the **standard base transcript** for ALL templates.
This ensures the transcript is always known — no need to extract/transcribe later.

**Base transcript (English):**
> In the year twenty twenty-four, the world changed forever. Nations rose and fell, heroes emerged from the shadows, and ordinary people faced extraordinary challenges.

**When the user specifies a language**, translate the base transcript to their language:

- Vietnamese → `"Năm hai nghìn không trăm hai mươi tư, thế giới thay đổi mãi mãi. Các quốc gia hưng thịnh và sụp đổ, anh hùng xuất hiện từ bóng tối, và những người bình thường đối mặt với thử thách phi thường."`
- Japanese → `"二千二十四年、世界は永遠に変わった。国々は興亡し、英雄は影から現れ、普通の人々は非凡な試練に直面した。"`
- Korean → `"이천이십사년, 세계는 영원히 변했습니다. 나라들이 흥망하고, 영웅들이 그림자에서 나타나고, 평범한 사람들이 비범한 도전에 직면했습니다."`
- (Any other language: translate the base transcript yourself)

**Why this text?** It's generic (not project-specific), covers varied phonemes (numbers, nouns,
verbs), and is ~5 s at normal speed — ideal as a voice cloning reference.

```bash
# Example: Vietnamese template
curl -s -X POST http://127.0.0.1:8787/tts/templates \
  -H 'Content-Type: application/json' \
  -d '{
    "name": "narrator_male_vn",
    "text": "Năm hai nghìn không trăm hai mươi tư, thế giới thay đổi mãi mãi. Các quốc gia hưng thịnh và sụp đổ, anh hùng xuất hiện từ bóng tối, và những người bình thường đối mặt với thử thách phi thường.",
    "instruct": "male, moderate pitch, young adult",
    "speed": 1.0
  }'
```

`name`: letters, digits, `-` and `_`, up to 64 characters. Answer (201):

```json
{"name": "narrator_male_vn", "audio_path": "~/.scenewright/tts-templates/narrator_male_vn.wav",
 "text": "...", "instruct": "male, moderate pitch, young adult", "duration": 5.4, "source": "generated"}
```

The `text` field serves a dual purpose:
1. **During template creation:** OmniVoice speaks this text to generate the template WAV
2. **During scene narration:** used as the reference transcript for voice cloning (phoneme alignment)

Same base transcript across all templates → the transcript is always known → consistent voice
cloning without transcript extraction.

### Step 2: Listen & Verify

Open the returned `audio_path` and check the voice matches your vision. If not, delete it
(`DELETE /tts/templates/<NAME>`) and recreate it with a different `instruct`.

### Step 3: Link to Project

Either store the template WAV on the project, so narration uses it by default:

```bash
curl -s -X PATCH http://127.0.0.1:8787/projects/<PID> \
  -H 'Content-Type: application/json' \
  -d '{"narrator_ref_audio": "<audio_path from step 1>"}'
```

Or pass the `template` name when narrating (recommended — it sends the WAV and its transcript together):
```bash
curl -s -X POST http://127.0.0.1:8787/videos/<VID>/narrate \
  -H 'Content-Type: application/json' \
  -d '{"template": "narrator_male_vn", "speed": 1.1}'
```

## Instruct Terms

Scenewright does not validate `instruct` (a free string up to 500 characters passed to OmniVoice); these are terms OmniVoice understands.

### English
- **Gender:** male, female
- **Age:** child, teenager, young adult, middle-aged, elderly
- **Pitch:** very low pitch, low pitch, moderate pitch, high pitch, very high pitch
- **Style:** whisper
- **Accent:** american accent, british accent, australian accent, canadian accent, indian accent, japanese accent, korean accent, chinese accent, russian accent, portuguese accent

### Tips
- Use comma + space between terms: `"male, low pitch, american accent"`
- Keep instruct short — 2-3 terms work best
- For Vietnamese narration, `"male, moderate pitch, young adult"` gives a clear documentary voice
- `speed: 1.1` gives slightly faster, more dynamic pacing

## API Reference

| Endpoint | Method | Description |
|----------|--------|-------------|
| `/tts/templates` | POST | Create voice template (`name`, `text`, `instruct`, `speed`) |
| `/tts/templates` | GET | List all templates |
| `/tts/templates/<NAME>` | GET | Get template details |
| `/tts/templates/<NAME>` | DELETE | Delete template |
| `/tts/templates/import` | POST | Register a real recording (see `/sw-import-voice`) |
| `/tts/generate` | POST | Speak one test text (`text`, `template`, `speed`) |

## Important Notes

- Voice templates use **voice design** (the `instruct` string) to generate an anchor voice
- When narrating scenes, the template WAV is the **reference audio** for voice cloning
- This ensures every scene sounds like the same narrator
- CPU mode only (MPS produces artifacts) — loading the model takes a few minutes the first time,
  then allow about 45 s per template
- Template WAVs are saved permanently in `~/.scenewright/tts-templates/` (under `$SCENEWRIGHT_HOME`),
  indexed in `templates.json` there
