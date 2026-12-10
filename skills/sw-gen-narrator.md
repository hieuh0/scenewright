---
name: sw-gen-narrator
description: Write documentary-style narrator text for every scene from its prompts, save it, then speak it with OmniVoice using a voice template; use it before /sw-concat-fit-narrator.
---

# sw-gen-narrator — Generate Narrator Text + TTS for All Scenes

Auto-generate documentary-style narrator text from scene video_prompts, then generate the narration
audio with OmniVoice using a voice template.

Usage: `/sw-gen-narrator <video_id> [--force] [--language vi] [--speed 1.1]`

Prepares audio for `/sw-concat-fit-narrator`.

Narration runs on the Scenewright server with **OmniVoice** (a local Python 3.10 child process; see
`/sw-gen-tts-template` for installation and `TTS_PYTHON_BIN`). It does not touch Flow or the queue.

## Step 1: Load project, video, scenes

```bash
curl -s http://127.0.0.1:8787/videos/<VID>
curl -s http://127.0.0.1:8787/projects/<PID>
curl -s http://127.0.0.1:8787/videos/<VID>/scenes
```

Note: project name, `language`, `story` context, `narrator_voice` and `narrator_ref_audio`.
Scenes come back sorted by `display_order`.

### Classify scenes: cinematic vs interview

Detect interview scenes by checking if the scene's `prompt` contains "interview" (case-insensitive)
or if `character_names` includes "Documentary Interview Studio" or a similar interview-setting entity.

- **Cinematic scenes** → generate narrator audio (voiceover describing action/context)
- **Interview scenes** → **SKIP narrator entirely**: these scenes keep their original video audio
  (the character "speaks" naturally). No narrator_text, no narration file.
- **Dialogue scenes** → **SKIP narrator** too: the `video_prompt` (or `transition_prompt`) has a
  character speaking on screen, e.g. `@Mai says: ...`. Their lip-synced speech comes from the Flow
  clip (Omni 1.2 Flash, the character's Flow voice); narration would duck it to `sfx_volume` and
  trim the scene. OmniVoice narration cannot lip-sync, so it belongs on scenes where no mouth is
  seen speaking. See "Dialogue vs narration" in `/sw-gen-videos`.

Print classification:
```
Scene 00 [INTERVIEW] The Surgeon — skip narrator
Scene 01 [CINEMATIC] JSA Checkpoint — will narrate
Scene 02 [CINEMATIC] North Korean Barracks — will narrate
...
Interview scenes (skipped): N
Cinematic scenes (will narrate): M
```

## Step 2: Check voice template

```bash
curl -s http://127.0.0.1:8787/tts/templates
```

If NO templates exist and the project has no `narrator_ref_audio`:
```
No voice template found. Run /sw-gen-tts-template first to create one
(or /sw-import-voice to register a real recording).
Voice consistency requires a template — without it, each scene sounds different.
```
**ABORT** — do not proceed without a voice template.

If templates exist, list them and ask the user which to use (or default to the first one).

**Channel voices:** a channel's own voice recording (for example a `voice_template*.wav` the user
keeps with their YouTube channel files) must first be registered with `/sw-import-voice`. The
server only accepts reference audio that is a voice template or a file under the Scenewright output
directory.

**Priority:** template named by the user > a `ref_audio` path the user gives (must be under the
output directory) > project's `narrator_ref_audio`. With no template and no reference audio, the
project's `narrator_voice` (an OmniVoice `instruct` string) is used, and voices will vary per scene.

## Step 3: Generate narrator text for each scene

For each scene (sorted by display_order):

### Skip logic:
- If the scene is classified as **INTERVIEW** → always skip (no narrator for interview scenes)
- If the scene already has `narrator_text` AND not `--force` → skip

### Read the scene's `video_prompt` and `prompt`

The `video_prompt` describes what happens in the video (sub-clip timing).
The `prompt` describes the still image (frame 0).
The project `story` provides overall narrative context.

### Generate narrator_text following these rules:

**Language:** Use `--language` or the project's `language` field.

**CRITICAL: Narrator MUST be shorter than the video.**
Each scene video is 8 s. With the 1 s head skip in the film (`skip_head_s`), usable video = 7 s.
With a 0.5 s buffer, the narrator must fit in ~6.5 s max.
At 1.1x speed: Vietnamese ~5.5 words/sec, English ~4.5 words/sec.

**Word count limits (HARD MAX — never exceed):**

These limits assume a fast reading style (speed about 1.1). These limits fit within an 8 s video (7 s usable after
the 1 s head skip).

| Language | Max Words | ~Duration | Words/sec | Notes |
|----------|-----------|-----------|-----------|-------|
| Vietnamese | 22 | ~6.5s | ~3.5 | Tonal, diacritics slow TTS. 2-3 punchy sentences |
| English | 22 | ~6.5s | ~3.5 | Standard baseline |
| Japanese | 33 | ~6.5s | ~5.0 | Short words, particles add up fast (は、を、に) |
| Korean | 22 | ~6.5s | ~3.5 | Agglutinative, long compound words = fewer needed |
| Thai | 24 | ~6.5s | ~3.8 | Tonal like Vietnamese, no spaces between words |
| Chinese (ZH) | 28 | ~6.5s | ~4.3 | Each character = 1 syllable, very dense |
| Spanish | 24 | ~6.5s | ~3.8 | Slightly faster than English |
| French | 24 | ~6.5s | ~3.8 | Liaison makes speech flow faster |
| Arabic | 20 | ~6.5s | ~3.0 | Long words, formal style = slower delivery |
| Hindi | 22 | ~6.5s | ~3.5 | Compound verbs take time |

**Why strict?** TTS at 1.2x speed — 22 Vietnamese words ≈ 6.5 s. Usable video = 7 s after the head
skip. Over 22 words risks a cut-off mid-sentence. Under 18 words = dead air.

For scenes longer than 8 s (Omni 1.2 allows 3-15 s), scale the limit with the scene's duration:
usable = duration - 1 s - 0.5 s buffer.

**Rule of thumb for unlisted languages:** MAX 22 words. Adjust down for languages with long compound
words (German, Finnish), adjust up for languages with short particles (Japanese, Chinese).

**Documentary narrator style:**

DO:
- Add context the viewer CAN'T see: historical facts, stakes, motivations
- Add emotion and tension: "One wrong move — and it's war"
- Use short punchy sentences, varied rhythm
- Build a narrative arc across scenes (setup → rising → climax → resolution)
- Match the story's genre and tone
- Reference character names from the scene's `character_names`

DON'T:
- Describe what's visually obvious: "We see a ship sailing" (the viewer sees it)
- Use filler phrases: "In this scene...", "Meanwhile...", "As we can see..."
- Exceed the word count (too long = cut off mid-sentence at 8 s)
- Be too short (< 18 words = dead air, awkward silence)
- Use passive voice: "The ship was attacked" → "Iran attacked the ship"

**Punctuation and pacing cues** (they shape any TTS voice's delivery):
- Em dash (`—`): a short dramatic pause before revealing a crucial plot word.
- Ellipsis (`...`): a lingering, contemplative trail.
- Comma (`,`): splits complex thoughts into 4–6 word cadences, preventing rushed phonemes.

### Example (military documentary, Vietnamese):

Scene video_prompt: `0-3s: Captain Harris stands on the bridge scanning the horizon. 3-6s: Radar shows multiple fast contacts approaching. 6-8s: Captain grabs radio and orders battle stations.`

narrator_text: `Đại tá Harris phát hiện tín hiệu radar bất thường. Hàng chục tàu cao tốc Iran lao thẳng về phía đoàn hộ tống.`
(20 words, ~6 s at 1.2x, adds Iran + convoy context not visible in the scene)

### Example (military documentary, English):

narrator_text: `Colonel Harris detects unusual radar signatures. Dozens of Iranian fast boats racing toward the convoy.`
(15 words, ~5 s at 1.2x — adds Iran context, punchy)

## Step 4: Save narrator_text to each scene

For each scene with generated text:

```bash
curl -s -X PATCH http://127.0.0.1:8787/scenes/<SID> \
  -H 'Content-Type: application/json' \
  -d '{"narrator_text": "<generated_text>"}'
```

## Step 5: Show all narrator texts for review

Print a table:

```
Scene | Words | Est. Duration | Narrator Text
------|-------|---------------|---------------
  000 |    20 |         6.0s  | Đại tá Harris phát hiện tín hiệu radar...
  001 |    22 |         6.5s  | Tàu dầu Meridian Star nặng nề tiến...
  002 |    19 |         5.5s  | Eo biển Hormuz — 20% dầu thế giới...
  ...
Total: 40 scenes, ~800 words, ~260s narration
```

Ask the user: "Review OK? Type 'yes' to generate narration, or 'edit N' to modify scene N's text."

## Step 6: Generate narration for all scenes

`POST /videos/<VID>/narrate` speaks every scene's `narrator_text` in one OmniVoice model load and
writes `<project dir>/tts/scene_NNN_<SID>.wav` (the path `/sw-concat-fit-narrator` reads):

```bash
curl -s -X POST http://127.0.0.1:8787/videos/<VID>/narrate \
  -H 'Content-Type: application/json' \
  -d '{"template": "<template_name>", "speed": 1.1}'
```

**Large videos (40+ scenes):** the model loads once per call (about 3 minutes) and then takes about
45 s per scene on CPU. Split the work with `from_scene` / `to_scene` (inclusive `display_order`
bounds), for example 10 scenes per call:

```bash
curl -s -X POST http://127.0.0.1:8787/videos/<VID>/narrate \
  -H 'Content-Type: application/json' \
  -d '{"template": "<template_name>", "speed": 1.1, "from_scene": 0, "to_scene": 9}'
```

One scene only: `"from_scene": N, "to_scene": N`. (`POST /tts/generate` speaks a single text but
writes to a shared scratch folder, not the scene's narration path, so use it only for tests.)

At most two narration calls run at once on the server; wait for each answer instead of firing many.

### Voice consistency

**CRITICAL: the voice needs BOTH the reference audio AND its exact transcript.**
Without the transcript, OmniVoice falls back to a generic voice → each scene sounds different.

- `template` (recommended) passes the template's WAV and its stored transcript together.
- `ref_audio` + `ref_text`: pass both. If `ref_text` is missing, the server looks the transcript up
  from the template that owns that WAV; for any other file it has none, so always send it: without `ref_text`
  the reference audio is ignored and the voice falls back to `instruct`.
  `ref_audio` must be a voice template or a file under the Scenewright output directory.
- Nothing given: the project's `narrator_ref_audio` is used, else the project's `narrator_voice` as
  `instruct` (designed voice, not cloned: less consistent).
- Same template for ALL scenes = consistent voice.
- `speed: 1.1` recommended for documentary pacing.

### Where does the transcript come from?

The transcript is the **exact text spoken in the reference audio**.

- Template made by `/sw-gen-tts-template`: the standard base transcript used during creation
  (stored with the template).
- Template imported by `/sw-import-voice`: the confirmed transcript (typed by the user or transcribed
  with faster-whisper on import).

### Not available in Scenewright: Edge TTS neural voices

The older tool's notes also offered Microsoft Edge TTS voices (`vi-VN-NamMinhNeural`,
`vi-VN-HoaiMyNeural`). Scenewright only speaks with OmniVoice; for a similar timbre, create an
OmniVoice template with a matching `instruct` (for example `"male, low pitch, middle-aged"`) or
import a recording of the voice you want.

**No mixing here.** Mixing with the scene sound happens in `/sw-concat-fit-narrator`.

### --force

`narrate` keeps WAVs that already exist (over 1 KB) and only speaks the missing ones. To redo
narration for some scenes, delete their `<project dir>/tts/scene_NNN_<SID>.wav` files, then call
`narrate` for that range again.

## Step 7: Verify and output

The response reports every scene in the range:

```json
{
  "video_id": "<VID>",
  "scenes": [{"scene_id": "...", "display_order": 0, "narrator_text": "...",
              "status": "COMPLETED", "audio_path": ".../tts/scene_000_<SID>.wav",
              "duration": 6.3, "error": null}],
  "scenes_narrated": 38, "scenes_skipped": 2, "scenes_failed": 0
}
```

`SKIPPED` = no `narrator_text` (interview scenes). `FAILED` carries the error; re-run that range.
The `duration` values are what `/sw-concat-fit-narrator` uses to cut each scene. Narration WAVs
are shared by every video of the project (one `tts/` folder per project).

Print:
```
Narrator generation complete: <project_name>
  Cinematic scenes narrated: N/M
  Interview scenes (skipped): K
  Language: Vietnamese
  Voice: <template_name or ref_audio>
  Speed: 1.1x
  Total narration: XXXs
  Output: <project dir>/tts/

  Next step: /sw-gen-text-overlays <video_id> (optional), then /sw-concat-fit-narrator <video_id>
  Note: Interview scenes keep original video audio (no narrator overlay).
```

## Narrative Arc Guide

When writing narrator text for 30-40 scenes, follow a narrative arc:

| Phase | Scenes | Tone | Example |
|-------|--------|------|---------|
| **Setup** | 1-5 | Calm, informative | "Eo biển Hormuz — tuyến đường huyết mạch..." |
| **Rising** | 6-15 | Building tension | "Radar phát hiện nhiều tín hiệu bất thường..." |
| **Climax** | 16-25 | Intense, urgent | "Iran tấn công! Hàng chục tàu lao về phía đoàn hộ tống!" |
| **Resolution** | 26-35 | Relief, reflection | "Đoàn tàu đã vượt qua eo biển an toàn..." |
| **Epilogue** | 36-40 | Reflective, closing | "Chiến dịch Hormuz Shield — bài học về sức mạnh răn đe..." |

## Common Issues

| Issue | Cause | Fix |
|-------|-------|-----|
| Narration sounds different each scene | No voice template | Run `/sw-gen-tts-template` or `/sw-import-voice` first |
| 503 from narrate | OmniVoice interpreter missing | Install Python 3.10 + omnivoice, or set `TTS_PYTHON_BIN` (see `/sw-gen-tts-template`) |
| 502 from narrate | OmniVoice crashed | Read `error`; try fewer scenes per call; run `/sw-doctor` |
| 400 on `ref_audio` | File outside templates/output dir | Import it with `/sw-import-voice` and use `template` |
| Narrator text too long | Exceeds word count | Keep under 22 VN / 22 EN words |
| Dead air in scene | Narrator text too short | Aim for 18+ VN / 18+ EN words |
| Wrong language | Didn't match project language | Use `--language` or check `project.language` |
| Old narration kept after editing text | Existing WAVs are never overwritten | Delete the scene's WAV, then narrate again |
| Narrator describes visuals | Bad writing style | Remove "we see", describe context/stakes instead |
