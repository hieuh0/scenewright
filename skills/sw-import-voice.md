---
name: sw-import-voice
description: Register an existing voice recording as a reusable OmniVoice voice template, with a confirmed transcript, so narration clones that real voice; use it when the user has a WAV of the voice they want.
---

# sw-import-voice — Import Existing Voice as Template

Register an existing voice recording as a reusable voice template for narration. The server copies
the file into the template store, transcribes it (or takes your transcript) and registers it.

## When to Use

- You have a real voice recording you want to use for narration
- You want to clone a specific voice rather than designing one with `instruct`
- Complementary to `/sw-gen-tts-template`, which creates synthetic voices

## Prerequisites

- Scenewright server running: `curl -s http://127.0.0.1:8787/health`
- For auto-transcription: `faster-whisper` installed in the same Python the server uses for
  OmniVoice (`python3.10` by default, or `TTS_PYTHON_BIN`; see `/sw-gen-tts-template`).
  `WHISPER_MODEL` picks the model (default `large-v3`).
- The recording anywhere on the local disk (absolute path). The server copies it into
  `~/.scenewright/tts-templates/<NAME>.wav`.

## Workflow

### Step 1: Locate the recording

Ask the user for the file path. The file should be:
- Format: WAV preferred (any encoding — pcm_s16le, pcm_f32le, etc.); any audio ffprobe reads is accepted
- Duration: 3-10 s ideal for voice cloning
- Content: clear speech, minimal background noise

```bash
ffprobe -v quiet -show_entries format=duration -of csv=p=0 "<WAV_PATH>"
```

### Step 2: Import with transcription

Template name: derive it from the filename (e.g. `vi_male_narrator.wav` → `vi_male_narrator`;
letters, digits, `-` and `_`).

```bash
curl -s -X POST http://127.0.0.1:8787/tts/templates/import \
  -H 'Content-Type: application/json' \
  -d '{
    "name": "<TEMPLATE_NAME>",
    "audio_path": "<WAV_PATH>",
    "transcribe": true,
    "instruct": "<VOICE_DESCRIPTION>"
  }'
```

The server transcribes with faster-whisper `large-v3` on CPU. **This takes ~60 s or more (model
loading + transcription). Be patient.** Answer (201):

```json
{"name": "<TEMPLATE_NAME>", "audio_path": "~/.scenewright/tts-templates/<TEMPLATE_NAME>.wav",
 "text": "<TRANSCRIPT>", "instruct": "<VOICE_DESCRIPTION>", "duration": 6.2, "source": "imported"}
```

If the user already has the exact transcript, skip transcription and send it instead:
`"ref_text": "<CONFIRMED_TRANSCRIPT>"` (one of `ref_text` or `"transcribe": true` is required).

### Step 3: Confirm the transcript

Show `text` to the user and ask them to confirm or correct it. An accurate transcript is critical
for voice cloning quality.

If they correct it, import again under the same name with the corrected text (this replaces the
template):

```bash
curl -s -X POST http://127.0.0.1:8787/tts/templates/import \
  -H 'Content-Type: application/json' \
  -d '{
    "name": "<TEMPLATE_NAME>",
    "audio_path": "<WAV_PATH>",
    "ref_text": "<CONFIRMED_TRANSCRIPT>",
    "instruct": "<VOICE_DESCRIPTION>"
  }'
```

### Step 4: Verify via API

```bash
curl -s http://127.0.0.1:8787/tts/templates/<NAME>
curl -s http://127.0.0.1:8787/tts/templates
# Should list the new template
```

### Step 5: Test voice clone

Generate a short test sentence with the imported voice:

```bash
curl -s -X POST http://127.0.0.1:8787/tts/generate \
  -H 'Content-Type: application/json' \
  -d '{
    "text": "<SHORT_TEST_SENTENCE_IN_SAME_LANGUAGE>",
    "template": "<TEMPLATE_NAME>"
  }'
```

`template` sends the WAV and its transcript together. The answer gives `audio_path` (a scratch file)
and `duration`. Play it for the user to verify the voice matches the original.

Then use it for narration: `/sw-gen-narrator` with this template, or
`POST /videos/<VID>/narrate` with `{"template": "<TEMPLATE_NAME>"}`.

## Naming Convention

| Language | Template name pattern | Example |
|----------|----------------------|---------|
| Vietnamese | `vi_{gender}_narrator` | `vi_male_narrator` |
| English | `en_{gender}_narrator` | `en_female_narrator` |
| Japanese | `ja_{gender}_narrator` | `ja_male_narrator` |
| Multi-lang | `{primary_lang}_{gender}_narrator` | `vi_male_narrator` |

## Notes

- **Transcript accuracy matters** — the transcript must match the audio closely for good voice
  cloning. Always confirm with the user.
- **CPU only** — whisper large-v3 and OmniVoice both run on CPU. MPS produces artifacts.
- **3-10 s audio** — shorter clips lack enough voice characteristics; longer clips slow down cloning.
- **One template per voice** — don't register multiple templates for the same voice. Re-import under
  the same name to update it.
- `DELETE /tts/templates/<NAME>` removes the template and its copied WAV; the original recording
  you imported from is left alone.
- Errors: 400 = file not found or not audio; 503 = Python interpreter missing; 502 = transcription
  failed. See `/sw-doctor`.
- **Flow character voices are separate.** For the voice a Flow character speaks with in
  generated videos, list Flow's voices with `GET /flow-voices`, hear one with
  `POST /projects/<PID>/flow-voices/preview` (`voice`, `text` up to 120 characters, optional
  `style`), and save it on the entity with `PATCH /entities/<EID>` (`flow_voice`, `voice_style`).
  This skill is only for cloning a real recording for narration.
