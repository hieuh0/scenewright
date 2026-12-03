---
name: sw-gen-music
description: Generate background music or songs with Suno through the Scenewright server (templates, custom lyrics, descriptions, extend, stems), download them into the project and lay them under the film; use it when a video needs music.
---

# sw-gen-music — Generate Music via Suno

Generate background music or songs for video projects using the Suno API (sunoapi.org), through the
Scenewright server. Music does not use Flow or the generation queue.

## Prerequisites

- Scenewright server running: `curl -s http://127.0.0.1:8787/health`
- Suno API key set before starting the server: `export SUNO_API_KEY=your-key`
  (get one at sunoapi.org). Optional: `SUNO_BASE_URL`, `SUNO_MODEL` (default `V4`),
  `SUNO_POLL_INTERVAL` (s, default 5), `SUNO_POLL_TIMEOUT` (s, default 600).
- Song templates: the JSON files in `skills/song-templates/` of the Scenewright repo. Either set
  `SONG_TEMPLATES_DIR` to that directory, or copy them to `~/.scenewright/song-templates/` (the
  default location).

## Workflow

### Step 1: Choose a Template (Optional)

Browse the song templates to find the right style:

```bash
# List all templates (the index)
curl -s http://127.0.0.1:8787/music/templates | python3 -m json.tool

# Get a specific template (style, tags, example lyrics)
curl -s http://127.0.0.1:8787/music/templates/cinematic_epic
```

Available categories: Children & Family, Love & Romance, Pop, Rock, Hip-Hop, Electronic, Country & Folk, Cinematic, Motivational.

A 404 on the index means the templates are not where the server looks: see Prerequisites.

### Step 2: Generate Music

**Three modes:**

#### Mode A: Template-based (recommended for video projects)

Use a template to auto-fill style tags. Provide custom lyrics or let the template's example lyrics run:

```bash
# With custom lyrics + template style
curl -s -X POST http://127.0.0.1:8787/music/generate \
  -H 'Content-Type: application/json' \
  -d '{
    "template_id": "cinematic_epic",
    "prompt": "[Verse]\nFrom the shadows they emerge\nAcross the ancient sea\n[Chorus]\nRise, rise to glory\nThe world will hear our story",
    "title": "Rise to Glory",
    "poll": true
  }'

# Template defaults (uses example lyrics + suno_tags)
curl -s -X POST http://127.0.0.1:8787/music/generate \
  -H 'Content-Type: application/json' \
  -d '{
    "template_id": "lullaby_gentle",
    "title": "Goodnight Luna",
    "poll": true
  }'
```

#### Mode B: Custom (full control)

Provide your own lyrics and style tags:

```bash
curl -s -X POST http://127.0.0.1:8787/music/generate \
  -H 'Content-Type: application/json' \
  -d '{
    "prompt": "[Verse]\nWalking through the rain\nSearching for the light\n[Chorus]\nWe will find our way\nThrough the darkest night",
    "style": "lo-fi hip hop, chill, piano, rainy, 90 BPM",
    "title": "Rainy Night",
    "poll": true
  }'
```

#### Mode C: Description (AI writes everything)

Just describe what you want in natural language:

```bash
curl -s -X POST http://127.0.0.1:8787/music/generate \
  -H 'Content-Type: application/json' \
  -d '{
    "prompt": "an epic orchestral track for a military documentary about naval battles, dramatic and heroic",
    "instrumental": true,
    "custom_mode": false,
    "poll": true
  }'
```

Optional on every mode: `"model": "V4_5"` (see Models).

### Step 3: Check Results

Each generation produces **2 clips** (variations). The answer is `{"task_id": "..."}`, plus `task`
when `poll: true` (the server waits until the task finishes, up to `SUNO_POLL_TIMEOUT`; 504 after that).

```bash
# If poll was false, check status:
curl -s http://127.0.0.1:8787/music/tasks/<TASK_ID>

# Wait on the server until complete:
curl -s -X POST http://127.0.0.1:8787/music/tasks/<TASK_ID>/poll
```

**Task statuses:** `PENDING` → `GENERATING` → `SUCCESS` or `FAILED`

Check by hand every 30-60 s if you did not poll; do not write polling loops.

### Step 4: Download

```bash
curl -s -X POST http://127.0.0.1:8787/music/tasks/<TASK_ID>/download \
  -H 'Content-Type: application/json' \
  -d '{"project_id": "<PID>"}'
# Returns: {"task_id": "...", "downloaded": [{"clip_id": "...", "title": "...",
#           "path": "<project dir>/music/title_abcd1234.mp3", "size_bytes": ..., "duration": ...}]}
```

With `project_id` the tracks go to the project's `music/` folder; without it (send `{}`), to the
shared `_shared/music/` folder of the output directory. 409 if the task is not `SUCCESS` yet.

### Step 5: Use in Video (Optional)

Lay the downloaded track under the final film with the film endpoint's `music` option
(no ad-hoc ffmpeg):

```bash
curl -s -X POST http://127.0.0.1:8787/videos/<VID>/film \
  -H 'Content-Type: application/json' \
  -d '{
    "music": {"path": "<path from the download>", "volume": 0.3, "fade_in_s": 2, "fade_out_s": 3}
  }'
```

The music sits under the film's own audio (SFX + narration stay at full level), loops if shorter
than the film, is cut at the film's end and fades in and out. Combine with the other film options
from `/sw-concat-fit-narrator` or `/sw-concat`.

## Extend a Track

Continue or extend an existing clip from a previous generation:

```bash
curl -s -X POST http://127.0.0.1:8787/music/extend \
  -H 'Content-Type: application/json' \
  -d '{
    "audio_id": "<AUDIO_ID from clip>",
    "prompt": "[Chorus]\nKeep the fire burning bright",
    "continue_at": 120,
    "poll": true
  }'
```

## Vocal Removal (Stem Separation)

Separate vocals from instrumental:

```bash
curl -s -X POST http://127.0.0.1:8787/music/vocal-removal \
  -H 'Content-Type: application/json' \
  -d '{
    "task_id": "<TASK_ID>",
    "audio_id": "<AUDIO_ID>",
    "poll": true
  }'
# Returns the task with the instrumental and vocal tracks
```

## Convert to WAV

Get a lossless WAV from a generated clip:

```bash
curl -s -X POST http://127.0.0.1:8787/music/convert-to-wav \
  -H 'Content-Type: application/json' \
  -d '{
    "task_id": "<TASK_ID>",
    "audio_id": "<AUDIO_ID>",
    "poll": true
  }'
```

## Generate Lyrics Only

Ask Suno's AI to write lyrics from a description, optionally guided by a template's lyric tips:

```bash
curl -s -X POST http://127.0.0.1:8787/music/generate-lyrics \
  -H 'Content-Type: application/json' \
  -d '{
    "prompt": "a song about a cat astronaut exploring a candy planet",
    "template_id": "children_adventure",
    "poll": true
  }'
```

## Check Credits

```bash
curl -s http://127.0.0.1:8787/music/credits
```

## API Reference

| Endpoint | Method | Description |
|----------|--------|-------------|
| `/music/templates` | GET | List all song templates |
| `/music/templates/<NAME>` | GET | Get template details |
| `/music/generate` | POST | Generate music (returns task_id, 2 clips) |
| `/music/tasks/<TASK_ID>` | GET | Get task status + clips |
| `/music/tasks/<TASK_ID>/poll` | POST | Wait until the task is complete |
| `/music/tasks/<TASK_ID>/download` | POST | Download all clips to local files |
| `/music/generate-lyrics` | POST | Generate lyrics from prompt |
| `/music/extend` | POST | Extend/continue existing track |
| `/music/vocal-removal` | POST | Separate vocals from instrumental |
| `/music/convert-to-wav` | POST | Convert clip to WAV format |
| `/music/credits` | GET | Check Suno credits/quota |

## Models

| Model | Max Duration | Notes |
|-------|-------------|-------|
| V4 | 4 min | Highest audio quality |
| V4_5 | 8 min | Superior genre blending |
| V4_5PLUS | 8 min | Richer sound |
| V4_5ALL | 8 min | Better song structure |
| V5 | 8 min | Faster generation |
| V5_5 | 8 min | Custom model tailoring |

Default: `V4` (set via the `SUNO_MODEL` env var).

## Template → Suno Mapping

| Template Field | Suno API Field | Purpose |
|---------------|---------------|---------|
| `suno_tags` | `style` | Musical style descriptors (used when you send no `style`) |
| `example_lyrics` | `prompt` | Lyrics with section markers (used when you send no `prompt`) |
| `vocal_style` | (embedded in style) | Voice character |
| `bpm_range` | (embedded in style) | Tempo |
| `lyrics_guidelines.tips` | appended to the lyrics prompt | Style guidance for `generate-lyrics` |

## Tips

- Each generation costs ~10 Suno credits (5 per clip) and produces 2 variations
- Use `instrumental: true` for background music (no vocals)
- `poll: true` waits for completion (~30-120 s) — use for scripted workflows
- `poll: false` returns immediately with task_id — use for interactive workflows
- For video background music, `cinematic_epic` or `cinematic_emotional` templates work well
- For children's content, use `lullaby_gentle`, `children_adventure`, or `nursery_rhyme`
- Suno keeps generated files for about 15 days — download promptly; downloaded files are local and stay

## Important Notes

- Suno generates ~2-8 min tracks (depends on model). The film's `music` option cuts the track at the
  film's end (and loops it if it is shorter), so no manual trimming is needed
- Each generation creates 2 clip variations — listen and pick the best one
- Credits are per Suno account. Check `GET /music/credits` before many generations
- The `[Verse]`, `[Chorus]`, `[Bridge]`, `[Outro]` markers in lyrics control song structure
- Use `[Instrumental]`, `[Soft]`, `[Powerful]`, `[Whispered]` tags for dynamics
- Style field: max 200 chars (V4) or 1000 chars (V4.5+)
- Title field: max 80 chars (V4/V4_5ALL) or 100 chars (others)
- Prompt field: max 3000 chars (V4) or 5000 chars (V4.5+)
- Errors: 502 = Suno rejected the call (key, credits, content); 504 = poll timed out (check the task
  again later). See `/sw-doctor`.
