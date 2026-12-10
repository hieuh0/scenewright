---
name: sw-thumbnail
description: Generate 4 YouTube-optimized thumbnail variants for a project video in the visible Flow tab, then compose them to 1280x720; use when a video needs a thumbnail.
---

Generate 4 YouTube-optimized thumbnail variants for a project video.

Usage: `/sw-thumbnail [project_id] [--driver agent|click]`

## Driver (optional)

`--driver agent` (default): the thumbnail jobs go to Flow Agent, up to `batch_size`
images per message (one real Enter press), and every result is verified afterwards.
Missing or mismatched results are re-made automatically with `click`.

`--driver click`: the extension fills the Flow composer and makes one real click on
Generate per thumbnail. Use it to redo a single variant or when you need tight
control over one image.

Nothing is generated inside the HTTP call: `POST /projects/<PID>/thumbnail-jobs`
only queues a job (status `QUEUED`), and the extension runs it in the visible Flow
tab with a random 20-45 s gap between units of work.

## Step 0: Preflight

```bash
curl -s http://127.0.0.1:8787/queue
curl -s http://127.0.0.1:8787/projects/<PID>/flow-project
```

- `extension_connected` must be `true` and `pause.paused` must be `false`.
- The project must be linked to a Flow project. If it is not, the user creates
  the project in the Flow UI and links it with `PUT /projects/<PID>/flow-project`
  (`{"flow_project_id": "<uuid>"}`). Or let Scenewright make one: `POST /projects/<PID>/flow-project` (see `/sw-create-project`).
- The Flow project tab must be open in the browser.

If the queue is paused, stop and send the user to `/sw-doctor`. Never resume it
yourself.

## Step 1: Load project context

```bash
curl -s http://127.0.0.1:8787/projects/<PID>
curl -s http://127.0.0.1:8787/projects/<PID>/videos
curl -s http://127.0.0.1:8787/projects/<PID>/entities
curl -s http://127.0.0.1:8787/videos/<VID>/scenes
curl -s http://127.0.0.1:8787/materials
```

From `GET /materials`, take the entry whose `id` matches the project's `material`
and use its `scene_prefix` as the material style prefix.

Extract and understand:
- **Story**: what is this video about? What is the conflict? What is at stake?
- **Main character(s)**: who drives the story? (must have `media_id` for refs)
- **Key conflict**: what dramatic moment defines the video?
- **Language**: match the project language for text on thumbnail

## Step 2: Create 2-LINE TEXT

Every thumbnail needs **2 lines of text**:

**Line 1 (HOOK):** 2-3 power words — emotion/urgency/shock
**Line 2 (CONTEXT):** 5-8 words — what the video is about, answers "why click?"

### Examples:
- Military: Line 1 = "IRAN TẤN CÔNG!" / Line 2 = "Hải Quân Mỹ Mắc Kẹt Eo Biển Tử Thần"
- Romance: Line 1 = "CÔ ẤY ĐÃ CHẾT?" / Line 2 = "Bí Mật Kinh Hoàng Sau Đám Cưới"
- Action: Line 1 = "KHÔNG AI SỐNG SÓT" / Line 2 = "Vụ Cướp Thế Kỷ Tại Ngân Hàng Trung Ương"

### Rules:
- Both lines in project's language
- Line 1: provocative, uses power words (ATTACK, DEATH, IMPOSSIBLE, SHOCK, SECRET)
- Line 2: gives context — what/who/why (not just repeating Line 1)
- Line 2 makes Line 1 specific: "IRAN ATTACKS!" + "US Navy Trapped in Deadly Strait" → viewer knows WHAT

## Step 3: Build 4 thumbnail prompts

**ALL prompts MUST include:**
1. The hook text as bold text IN the image (not overlay)
2. Character names in `character_names` for face consistency
3. The project's material style prefix

### Non-English Text (CRITICAL)

For non-English text (Vietnamese, etc.), use the **language hint pattern** in prompts:
```
bold [COLOR] text in [LANGUAGE] clearly "[TEXT WITH DIACRITICS]" at [POSITION]
```

Example:
```
bold yellow text in Vietnamese clearly "IRAN TẤN CÔNG!" at top center in thick sans-serif font with red outline,
smaller white text in Vietnamese clearly "HẢI QUÂN MỸ MẮC KẸT EO BIỂN TỬ THẦN" below in bold font with shadow
```

**Without "in [Language] clearly":** Flow tends to reject the prompt or garble the
diacritical characters.

### Prompt template:

```
[MATERIAL_PREFIX] YouTube thumbnail,
bold [COLOR1] text in [LANGUAGE] clearly "[LINE1_HOOK]" at [POSITION] in thick sans-serif font with [OUTLINE_COLOR] outline,
smaller [COLOR2] text in [LANGUAGE] clearly "[LINE2_CONTEXT]" below in bold font with [SHADOW] shadow,
[MAIN_SUBJECT + EMOTION + ACTION],
[CAMERA_ANGLE + COMPOSITION],
[SETTING/ENVIRONMENT],
[LIGHTING + COLOR_PALETTE],
4K, 8K, masterpiece, highly detailed, sharp focus, HDR,
1280x720, 16:9 YouTube thumbnail format
```

### 4 variants — each uses different angle:

**V1 — Face + Text (hook via emotion):**
Main character face HUGE (50% of frame), extreme emotion, 2-line text at top.
Background: threat/explosion/danger barely visible.

**V2 — Action + Text (hook via stakes):**
Wide cinematic angle, overwhelming threat visible, 2-line text at upper-left.
Shows scale of danger.

**V3 — Confrontation + Text (hook via conflict):**
Hero vs villain/threat facing each other, 2-line text at top.
Clear visual tension between two sides.

**V4 — Mystery + Text (hook via curiosity):**
Character reacting to something OFF-SCREEN, 2-line text at upper-right.
Viewer can't see what character sees → must click.

## Step 4: Collect character refs

From the entity list, include ALL main characters that have `media_id` in
`character_names`. This ensures faces match the video — critical for channel
consistency.

References are matched in Flow by asset TITLE. Check for clashes first:

```bash
curl -s http://127.0.0.1:8787/projects/<PID>/flow-assets
```

If any reference is flagged `duplicate_title`, ask the user to rename one of the
assets in Flow, then record the new title:

```bash
curl -s -X PATCH http://127.0.0.1:8787/flow-assets/<ASSET_ID> \
  -H 'Content-Type: application/json' -d '{"title": "<new title from Flow>"}'
```

If a variant fails because a reference could not be found (`ASSET_NOT_FOUND`),
tell the user; with their OK, queue that variant again without `character_names`
and warn that the face may not match the video.

## Step 5: Queue 4 thumbnail jobs

One call per variant. The queue paces the work itself; do not add sleeps.

```bash
curl -s -X POST http://127.0.0.1:8787/projects/<PID>/thumbnail-jobs \
  -H 'Content-Type: application/json' \
  -d '{
    "prompt": "<variant_prompt_with_text_embedded>",
    "character_names": ["<main_char1>", "<main_char2>"],
    "orientation": "HORIZONTAL",
    "driver": "agent",
    "variant": 1
  }'
```

Repeat with `"variant": 2`, `3`, `4`. Each answer (201) is the queued job (`id`,
`status: "QUEUED"`, `driver`, `project_id`); keep the 4 job ids.

A 409 means a name in `character_names` is unknown, has no reference image in
Flow yet, or shares its Flow title with another entity; the message says which.
Generate the missing references first (`/sw-gen-refs`), or with the user's OK
queue the variant without that name.

### Watch progress

Check every 30-60 s (never write a polling script or loop over the API):

```bash
curl -s "http://127.0.0.1:8787/jobs?project_id=<PID>"
curl -s http://127.0.0.1:8787/jobs/<JOB_ID>
curl -s http://127.0.0.1:8787/queue
```

Thumbnail jobs are listed with the project's other jobs; their `extra.purpose`
is `"thumbnail"`.

- `SUCCEEDED`: the image is saved locally; `output_path` is the file.
- `FAILED`: read `error_code` (`CREDIT_CEILING`, `CREDIT_COST_UNKNOWN`,
  `FLOW_REJECTED`, `UNSAFE_GENERATION`, `ASSET_NOT_FOUND`, `VERIFICATION_FAILED`,
  `TIMEOUT`, ...). Retrying is the user's decision:
  `POST /jobs/<JOB_ID>/retry` (default `{"driver": "click"}`). Send the user to
  `/sw-doctor` for anything unclear.
- `pause.paused: true` on `GET /queue`: Flow showed a warning (unusual activity,
  verification challenge, extension warning or Flow Agent error). Stop. Only the
  user resumes, after checking the Flow tab (`scenewright queue resume`).

## Step 6: Compose to YouTube size (1280x720)

For each finished variant, letterbox it to 1280x720 and (optionally) add the
channel logo:

```bash
curl -s -X POST http://127.0.0.1:8787/thumbnails/compose \
  -H 'Content-Type: application/json' \
  -d '{
    "image_path": "<output_path of the job>",
    "channel": "<CHANNEL>",
    "output_path": "<project output dir>/thumbnails/thumbnail_v1_yt.png"
  }'
```

- `channel` uses `<CHANNEL>_icon.png` from the channel directory; use `logo_path`
  for any other logo, or leave both out for no logo.
- If Flow garbled the in-image text, compose the text instead: add
  `"line1": "<LINE1_HOOK>"` (max 60 characters) and `"line2": "<LINE2_CONTEXT>"`
  (max 100). Line 1 is drawn in bold gold with a red outline at the top, line 2
  in white below it. Regenerate that variant without text in the prompt first,
  so the text is not doubled.
- `output_path` must be an absolute `.png` path inside the output folder
  (`$SCENEWRIGHT_OUTPUT_DIR`, default `~/.scenewright/output`); other paths get HTTP 400.
  Without `output_path` the file lands next to the image as `<name>_final.png`.
  The answer returns `output`, `width`, `height`.

## Step 7: Show all 4 and evaluate

Display all 4 thumbnails using Read tool.

For EACH thumbnail, evaluate honestly:
- Is the text readable? Bold enough? Well-positioned?
- Is the face big enough (30-50% of frame)?
- Is the emotion extreme (not neutral)?
- Are colors bright and saturated (not dark/muted)?
- Would YOU click this on YouTube?
- Does it create curiosity — what happens next?

Rate each: STRONG / OK / WEAK with reason.

Ask user: "Which one? 1-4, 'regenerate N', or 'all' to redo everything"

For `regenerate N`, queue that variant again with `--driver click` (one real click,
tight control).

## Step 8: Output

```
Thumbnails for: <project> — <video_title>
Hook text: <the hook words used>
Character refs: <names used>
Driver: <agent|click>

V1 (Face+Text): [RATING] — thumbnail_v1_yt.png
V2 (Action+Text): [RATING] — thumbnail_v2_yt.png
V3 (Confrontation+Text): [RATING] — thumbnail_v3_yt.png
V4 (Mystery+Text): [RATING] — thumbnail_v4_yt.png

Files: <project output dir>/thumbnails/thumbnail_v*_yt.png (1280x720)
```

The project output dir is `$SCENEWRIGHT_OUTPUT_DIR` (default
`~/.scenewright/output/<project-slug>_<id8>/`). Files are local and never expire.
