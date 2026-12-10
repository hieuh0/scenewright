---
name: sw-pipeline
description: Detect a project's state and run the remaining stages (references, scene images, videos, review, narration, final film) through the other sw skills, one gate at a time.
---

# sw-pipeline — Smart Full-Pipeline Orchestrator

Auto-detect project state and run the correct stages (continuation or full
run): references, scene images, videos, review, narration and the final film.
Every stage is a Scenewright pipeline call or another `/sw-*` skill; this skill
only decides the order, watches progress and stops on problems.

Usage: `/sw-pipeline [project_id] [orientation] [options]`

Options:
- `--driver agent|click`: driver for image stages (default `agent`, one Flow Agent
  message per batch of up to 10 images). Videos, CONTINUATION edits and uploads
  always use `click`.
- `--duration N`: video length in seconds (required when videos are pending;
  Veo 3.1 - Lite: 8 only; Omni 1.2 Flash: 3-15).
- `--chain`: generate videos with `/sw-gen-chain-videos` instead of `/sw-gen-videos`.
- `--tts`: include narration (needs `narrator_text` on scenes and a voice template).
- `--film`: assemble the final film at the end (`/sw-concat-fit-narrator`, or
  `/sw-concat` without narration).
- `--review`: run `/sw-review-video` after videos (light mode, at most 2 fix cycles).
- `--orientation H|V`: HORIZONTAL or VERTICAL (default: the video's `orientation`).
- `--upscale`: **Not available in Scenewright**: the Flow UI has no video upscale
  (`POST /videos/<VID>/upscale` always answers 422). Warn and continue; the
  generated clip is the deliverable.

Examples:
- `/sw-pipeline`: detect state and continue the active project
- `/sw-pipeline <PID> VERTICAL --duration 8 --tts --film`: full run
- `/sw-pipeline <PID> --driver click --duration 6`: one real click on Generate per image

---

## When to Use

- Starting a project after `/sw-create-project` (scenes exist)
- Resuming a partly done project
- Running all remaining stages with one command, with a person watching the Flow tab

Scenewright never runs unattended at scale: the extension works in the visible
Flow tab, one click at a time with a random 20-45 s gap between submits (up to
4 image or video jobs render at once), and it stops the whole queue on any Flow
warning. Keep Chrome and the Flow project tab open.

---

## Step 0: Pre-flight (abort on any failure)

```bash
curl -s http://127.0.0.1:8787/health
curl -s http://127.0.0.1:8787/queue
# Need: "extension_connected": true and "pause": {"paused": false, ...}
curl -s http://127.0.0.1:8787/projects/<PID>/flow-project
# Need: a flow_project_id; open its url in Chrome (signed in)
curl -s http://127.0.0.1:8787/queue/config
# Need: credit_cost_estimates for the image and video model labels you use
```

Then confirm the extension can still find Flow's controls (no clicks):

```bash
scenewright selfcheck --project <PID>
```

- Server down, extension not connected, queue paused, self-check FAIL: stop and run `/sw-doctor`.
- No Flow project linked: the user creates one in the Flow UI, then
  `PUT /projects/<PID>/flow-project` with `{"flow_project_id": "<uuid>"}` (see `/sw-create-project`).
- No credit estimate for a model label: jobs would fail with `CREDIT_COST_UNKNOWN`.
  Ask the user for the cost and set it with `PATCH /queue/config` (see `/sw-change-model`).
- Paused queue: **never resume it yourself.** Tell the user what `pause.detail`
  says and let them run `scenewright queue resume` after checking the Flow tab.

---

## Step 1: Resolve Project and State

### 1a. Project and video

```bash
curl -s http://127.0.0.1:8787/active-project        # when no project_id was given
curl -s http://127.0.0.1:8787/projects/<PID>
curl -s http://127.0.0.1:8787/projects/<PID>/videos  # use the first video unless told otherwise
curl -s http://127.0.0.1:8787/projects/<PID>/entities
curl -s http://127.0.0.1:8787/videos/<VID>/scenes
curl -s "http://127.0.0.1:8787/jobs?project_id=<PID>"
```

`PREFIX` is `vertical` or `horizontal` from the orientation.

### 1b. State detection

Count from the API answers (read the JSON, do not write a polling script):

| Stage | Done when | Pending list |
|---|---|---|
| References | every entity has `media_id` | entities with `media_id` null |
| Scene images | `<PREFIX>_image_status == COMPLETED` | other scenes |
| Videos | `<PREFIX>_video_status == COMPLETED` | other scenes |
| Review | review passed or 2 fix cycles spent | scenes under 7.5 |
| Narration | `POST /videos/<VID>/narrate` answered COMPLETED, SKIPPED or FAILED per scene | scenes with `narrator_text` and no WAV |
| Film | the video has `<PREFIX>_url` set | — |

Also note jobs already `QUEUED`, `CLAIMED` or `RUNNING` for the project: those
stages are in progress; do not queue them again (the pipelines skip them anyway
with "already queued").

### 1c. Print detected state and plan

```
Detected state for <project_name> [VERTICAL]:
  Refs:      2/2  ✓
  Images:    1/2  ← 1 queued
  Videos:    0/2
  Review:    —
  Narration: 0/2
  Film:      —

Plan:
  [ACTIVE]  Scene images (1 remaining, driver agent)
  [QUEUED]  Videos (8 s, click)
  [QUEUED]  Review (light)
  [QUEUED]  Narration (template vi_male_narrator)
  [QUEUED]  Film (fit to narration)
```

---

## Step 2: Stage Routing

Stages are **sequential gates**: each needs the previous one finished.

```
REFS -> IMAGES -> VIDEOS -> REVIEW -> NARRATION -> FILM
```

- The queue already overlaps Flow work: it clicks one job at a time, and up to
  4 image or video click jobs of one project render in Flow at once
  (`max_in_flight`). Uploads, Flow characters, edits and Flow Agent batches
  still run alone. There is nothing else to parallelise: never queue a stage
  twice. Narration (local TTS) may run while videos are still being generated,
  because it does not touch Flow.
- CONTINUATION scenes need their parent's image in Flow first: `/sw-gen-images`
  handles the waves.

---

## Step 3: Run Each Stage

### Stage 0a — Flow characters (look, personality, voice)

For characters and creatures that speak or recur, give each one a voice and a
personality, then make its Flow character. Without a reference image Flow draws
it on its character page from the entity's `image_prompt` (look and project
style), so characters need no separate reference image; an existing reference
in Flow is used instead. Free (image model), `click` only:

```bash
curl -s -X PATCH http://127.0.0.1:8787/entities/<EID> -H 'Content-Type: application/json' \
  -d '{"personality": "Brave, kind, a little shy", "flow_voice": "Achernar", "voice_style": "A young girl, soft and warm"}'
curl -s -X POST http://127.0.0.1:8787/projects/<PID>/flow-characters -H 'Content-Type: application/json' -d '{"views": ["portrait", "body"]}'
```

`views` (optional, default none) asks for Flow's picture slots before the
character is saved: `portrait` checks the picture Flow draws for every
character, `body` presses "Create body" and draws the character alone, head to
toe, from the entity's description (story context left out, which otherwise
made Flow draw a whole scene; send `body_prompt` with one `entity_ids` entry to
write that picture's prompt yourself). Both are free. To use your own pictures,
send `portrait_path` (and optionally `body_path`, without the `body` view) as
absolute local PNG/JPEG/WebP paths with exactly one `entity_ids` entry; an
uploaded portrait wins over a reference image in Flow, which wins over drawing
from `image_prompt`. Skip reasons include a name shared with another entity's
Flow character and an entity with no portrait, reference or `image_prompt`. With a performance note in
`voice_style`, Flow saves a custom voice named "<character> voice".

`flow_voice` is one of Flow's voices (Achernar: female, soft, high; Fenrir: male,
excitable, younger; Charon: male, informative, lower; Kore, Puck, Zephyr, ...).
`GET /flow-voices` lists them all with gender and character ("Female, firm, mid
pitch"): match them to each character's age, gender and temperament. To let the
user hear a pick, `POST /projects/<PID>/flow-voices/preview` with
`{"voice": "Kore", "text": "<the character's line, ≤120 chars>", "style": "<voice_style>"}`
and give them the returned `url` once its job has succeeded.
Wait until `GET /projects/<PID>/flow-characters` lists each one. From then on,
`click` scene images attach the Flow character of each `character_names` entry
instead of the reference image, and `reference` videos attach it as an
ingredient; `first_frame` and `first_last` videos use the scene images as frames
and get a character only through an `@name` mention, so faces and voices stay
the same. Write `@Mai`, `@Bim`
in scene prompts, video prompts and transition prompts where a character
appears, acts or speaks: the driver makes each a Flow mention (images, every
video mode of Omni 1.2 Flash and Veo 3.1 - Lite including start + end frames,
and Flow Agent batches), so the character is in the shot and the line is tied
to its voice. A mention alone is enough to put the character in an image
(checked 04/12 without any reference image). Not in CONTINUATION edits: there
a mention made Flow redraw the character alone instead of editing the scene,
so the driver types the name as a plain word. An `@name` with no Flow
character is typed as a plain word too. A failed character
job trashes its own draft; a stray character can be trashed with
`POST /projects/<PID>/flow-characters/discard`.

### Stage 0b — Reference images (places and props)

Run it after Stage 0a. Entities with a Flow character (or one being made) are skipped with "entity has a Flow character; it needs no reference image"; name one in `entity_ids` to make one anyway. Only for entities without a `media_id`. Run `/sw-gen-refs <PID> --driver <driver>`. It calls:

```bash
curl -s -X POST http://127.0.0.1:8787/projects/<PID>/reference-images \
  -H 'Content-Type: application/json' -d '{"driver": "agent"}'
```

Wait until every remaining entity has a `media_id` and no reference is flagged
`duplicate_title` in `GET /projects/<PID>/flow-assets`. A duplicate title must
be renamed in Flow by the user, then recorded with `PATCH /flow-assets/<ASSET_ID>`.

### Stage 1 — Scene images

Only after all references exist. Run `/sw-gen-images <PID> <VID> --driver <driver>`:

```bash
curl -s -X POST http://127.0.0.1:8787/videos/<VID>/scene-images \
  -H 'Content-Type: application/json' -d '{"orientation": "VERTICAL", "driver": "agent"}'
```

Re-run the same call after each wave until no scene is skipped with "parent
scene image is not in Flow yet". With driver `agent`, results Flow Agent
missed or got wrong are re-made automatically with `click` (see `GET /batches/<BATCH_ID>`).

### Stage 2 — Videos

Only after all scene images are COMPLETED. Run `/sw-gen-videos <PID> <VID> --duration <N>`
(or `/sw-gen-chain-videos` with `--chain`):

```bash
curl -s -X POST http://127.0.0.1:8787/videos/<VID>/scene-videos \
  -H 'Content-Type: application/json' -d '{"orientation": "VERTICAL", "duration_s": 8}'
```

Each video takes a few minutes plus the queue's gap. Check every 30-60 s.

### Stage 2.5 — Review

With `--review`, run `/sw-review-video <VID> --mode light`. Scenes at 7.5 or
more pass. For a lower score, the review skill rewrites `video_prompt` from the
fix guide (`PATCH /scenes/<SID>`) and queues the scene again with `force: true`
and `scene_ids`; under 4.0 the image is regenerated first. At most 2 cycles per
scene, then report it and continue.

### Stage 3 — Narration

With `--tts`, check the templates:

```bash
curl -s http://127.0.0.1:8787/tts/templates
```

No template: stop and ask the user to run `/sw-gen-tts-template` or
`/sw-import-voice`. Otherwise run `/sw-gen-narrator <VID>`, which calls
`POST /videos/<VID>/narrate` with the template.

### Stage 4 — Film

With `--film`: `/sw-concat-fit-narrator <VID>` when narration exists, else
`/sw-concat <VID>`. Both call `POST /videos/<VID>/film`.

---

## Step 4: Watching progress

Check every 30-60 s with single calls, never a loop script:

```bash
curl -s http://127.0.0.1:8787/queue                   # pause, active work, counts, next_dispatch_at
curl -s "http://127.0.0.1:8787/jobs?project_id=<PID>"  # per-job status and error_code
curl -s http://127.0.0.1:8787/videos/<VID>/scenes      # slot statuses
```

Print one line per check:

```
[sw-pipeline] Harbor Tales [VERTICAL]  stage IMAGES 1/2  queue: 1 queued, 1 running  next unit in 31 s
```

Stop and hand over to `/sw-doctor` when:
- `pause.paused` becomes true (a Flow warning). Tell the user; do not resume.
- `extension_connected` becomes false.
- A job is FAILED.
- Work has been `RUNNING` for over 10 minutes with no progress.

---

## Step 5: Failure Handling

| Failure | Detection | Action |
|---|---|---|
| Reference or image job FAILED | `error_code` on the job | `/sw-doctor <JOB_ID>`. Retrying is the user's decision: `POST /jobs/<JOB_ID>/retry` (click driver) |
| `UNSAFE_GENERATION` / `MINOR_INPUT_IMAGE` | `error_code` | Fix the prompt as the error message says, then queue that entity or scene again with `force: true`. Never resubmit unchanged |
| `CREDIT_COST_UNKNOWN` | `error_code` | Set `credit_cost_estimates` (Step 0), then retry |
| Scene skipped with a duplicate title | `skipped[].reason` | User renames in Flow, `PATCH /flow-assets/<ASSET_ID>`, re-run the stage |
| Agent batch mismatches | `VERIFICATION_FAILED` jobs, `retry_of` set on new click jobs | Nothing to do: already re-queued with `click` |
| Queue paused | `GET /queue` | Stop. The user checks the Flow tab and resumes |
| Review fails twice | scores under 7.5 after 2 cycles | Report the scene with its fix guide and continue |
| No voice template | `GET /tts/templates` empty | Stop; ask for `/sw-gen-tts-template` or `/sw-import-voice` |
| TTS 503 | narrate answers 503 | Python 3.10 with `omnivoice` missing; see `/sw-doctor` |

**Max retries:** 2 per scene per stage, each one confirmed by the user. Then log and skip.

---

## Step 6: Final Summary

```
Pipeline complete for <project_name>
  Refs:      2/2
  Images:    2/2   (1 re-made with click after verification)
  Videos:    2/2
  Review:    passed (2 good)
  Narration: 2/2
  Film:      ~/.scenewright/output/harbor_tales_1a2b3c4d/videos/<VID>/<video-title-slug>_final.mp4
  Failed:    0

Next: /sw-brand-logo, /sw-youtube-seo, then upload in YouTube Studio
```

---

## Sample project: end to end with skills only

The acceptance run for Scenewright: a 2-scene, 2-character project, from idea
to narrated film, using nothing but skills. A person keeps the Flow tab open
and watches it.

1. `/sw-create-project` — "Pip, a small red fox in a yellow raincoat, and
   Captain Mira, an otter in an orange jacket, sail out of a stormy harbor.
   2 scenes, vertical, 3d_pixar." The skill creates the project with the
   entities Pip, Captain Mira and Harbor, one video, scene 1 (ROOT) and scene 2
   (CONTINUATION of scene 1), each with `narrator_text`. It asks the user to
   create a Flow project in the Flow UI, links it, and sets the project active.
2. `/sw-change-model` — confirm the image and video model labels and set their
   `credit_cost_estimates`.
3. `/sw-pipeline <PID> VERTICAL --duration 8 --review --tts --film`, which runs:
   - `/sw-gen-refs <PID>`: three references (Pip and Captain Mira portrait,
     Harbor landscape) in one Flow Agent batch.
   - `/sw-gen-images <PID> <VID>`: scene 1 with its references (agent), then
     scene 2 as a click edit of scene 1's image.
   - `/sw-gen-videos <PID> <VID> --duration 8`: two click jobs.
   - `/sw-review-video <VID> --mode light`.
   - `/sw-gen-narrator <VID>` (after `/sw-gen-tts-template` if no template exists).
   - `/sw-concat-fit-narrator <VID>`: the final film.
4. Check: `/sw-status <PID>` shows every stage complete, `GET /queue` never
   showed a pause, and the film plays with narration.

---

## Common Issues

| Issue | Fix |
|-------|-----|
| `extension_connected: false` | Open Chrome with the extension enabled; see `/sw-doctor` |
| Stage stuck at 0/N | `GET /jobs?project_id=<PID>` for `error_code`; `next_dispatch_at` may just be the random gap |
| Jobs wait with an **OPEN** badge | Open the Flow project tab |
| `PREPARE_FAILED` on every job | Flow changed its UI; `scenewright selfcheck`, then `/sw-doctor` |
| TTS `torch not found` | Set `TTS_PYTHON_BIN` to a Python 3.10 with omnivoice, restart the server |

---

## Next Steps

| After pipeline | Skill |
|---|---|
| Add branding watermark | `/sw-brand-logo` |
| Thumbnails | `/sw-thumbnail` |
| Generate YouTube SEO | `/sw-youtube-seo` |
| Prepare for YouTube | `/sw-youtube-seo` (upload by hand in YouTube Studio) |
