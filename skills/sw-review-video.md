---
name: sw-review-video
description: Score every scene video for quality with an AI CLI reviewer (or by hand from contact sheets), then fix weak scenes by healing their prompts and re-queuing them; use it after /sw-gen-videos and before the final film.
---

Review AI-generated scene videos for quality.

Usage: `/sw-review-video <video_id> [--mode light|deep] [--by cli|manual] [--orientation VERTICAL|HORIZONTAL]`

Default mode: `light`. Default reviewer: `cli` (whatever the `video_review` role points at).

## Reviewer backends

The `video_review` role decides who scores:

```bash
curl -s http://127.0.0.1:8787/cli-providers/roles
# → {"roles": {"video_review": {"provider": "claude", "model": null, "effort": null}, "seo_writer": {...}},
#    "known_roles": [...], "providers": [{"provider": "claude", "binary": "claude", "installed": true, "efforts": [...]}, ...]}
```

- **`cli`** (default): `POST /videos/<VID>/review` runs the role's CLI (`claude`, `agy` or `codex`)
  on contact sheets of each scene. Needs that CLI binary on PATH (`installed: true`).
- **`manual`**: you — the agent running this skill — score the sheets with your own vision. The
  server builds contact sheets (`POST /videos/<VID>/review-sheets`), you read them and submit scores
  (`POST /videos/<VID>/review-submit`). Works everywhere — no CLI needed.

Switch the role (the server checks the binary and the model):

```bash
curl -s -X PATCH http://127.0.0.1:8787/cli-providers/roles \
  -H 'Content-Type: application/json' \
  -d '{"roles": {"video_review": {"provider": "manual"}}}'

# Or a CLI with a model and effort
curl -s -X PATCH http://127.0.0.1:8787/cli-providers/roles \
  -H 'Content-Type: application/json' \
  -d '{"roles": {"video_review": {"provider": "claude", "model": "<model>", "effort": null}}}'
```

Models a CLI offers: `GET /cli-providers/claude/models` (also `agy`, `codex`; cached for 5 minutes). To re-read the list now: `POST /cli-providers/claude/models/refresh` (at most once per 30 s per CLI).

When the role is `manual`, `POST /videos/<VID>/review` answers 409: use the manual path.

## Prerequisites

- `ffmpeg` + `ffprobe` installed
- Scenes must have completed videos (`<ori>_video_status = COMPLETED`) stored locally
- (`cli` only) the review CLI installed; (`manual`) nothing extra
- The browser extension is NOT required for review (it is for regenerating, Step 5)

## Step 1: Pre-check

```bash
# Verify server is up
curl -s http://127.0.0.1:8787/health

# Verify video exists
curl -s http://127.0.0.1:8787/videos/<VID>
```

**ABORT** if the server is down or the video is not found.

## Step 2: Check scenes have completed videos

```bash
curl -s http://127.0.0.1:8787/videos/<VID>/scenes
```

Orientation: the video's `orientation` (pass `orientation` explicitly when scenes have both).
For each scene, verify `<ori>_video_status = COMPLETED`.

**ABORT** if any scene is missing a completed video — tell the user to run `/sw-gen-videos` first.
(The server would skip such scenes with reason `no local <ori> clip`.)

To review only some scenes, pass `scene_ids`.

## Step 3a: Self review (`--by manual`)

Build the contact sheets — no AI CLI involved:

```bash
curl -s -X POST http://127.0.0.1:8787/videos/<VID>/review-sheets \
  -H 'Content-Type: application/json' \
  -d '{"mode": "light", "orientation": "HORIZONTAL"}' | python3 -m json.tool
# → {"video_id": "...", "sheets": [{"scene_id", "sheets": ["/abs/path/sheet_1.jpg", ...],
#                                    "n_frames", "fps", "prompt" (the rubric)}], "skipped": [...]}
```

Sheets persist under `<project dir>/videos/<VID>/review/<SID>/`. **Read each sheet image with
vision** and score the scene against the rubric in `prompt`: 6 dimensions (0.0–10.0), errors with
severity (CRITICAL/HIGH/MINOR) + time_range + description, usable_segments. Be strict on CRITICAL
errors (character morph, breed swap, role reversal, brand logo, wrong count) — any CRITICAL caps
character_consistency at 3.0 and the verdict below acceptable.

Submit the scores — the server applies the same validation, severity rules and caps as the CLI path:

```bash
curl -s -X POST http://127.0.0.1:8787/videos/<VID>/review-submit \
  -H 'Content-Type: application/json' \
  -d '{"mode": "light", "orientation": "HORIZONTAL", "scores": [
    {"scene_id": "<SID>", "n_frames": 32, "fps": 4.0,
     "dimensions": {"character_consistency": 8.0, "prompt_adherence": 7.5,
                    "motion_quality": 7.0, "visual_fidelity": 8.0,
                    "temporal_coherence": 7.5, "composition": 8.0},
     "errors": [{"severity": "MINOR", "time_range": "5s-6s",
                 "description": "background signage garbles"}],
     "usable_segments": [{"time_range": "0s-8s", "score": 8.0}]}
  ]}' | python3 -m json.tool
```

Not available in Scenewright: an endpoint that regenerates bad scenes straight from review scores.
Regenerate with the prompt-healing loop in Step 5 instead.

## Step 3b: CLI review (default, `--by cli`)

```bash
curl -s -X POST http://127.0.0.1:8787/videos/<VID>/review \
  -H 'Content-Type: application/json' \
  -d '{"mode": "light", "orientation": "HORIZONTAL"}'
```

**Body:**
- `mode`: `light` (default) or `deep`
- `orientation`: optional, resolved like the film (request, then video, then scenes)
- `scene_ids`: optional subset

The server extracts frames from each scene video into contact sheets, sends them to the configured
review CLI, and returns per-scene quality scores. One review runs at a time; long videos take
minutes, so do not set a short curl timeout. A scene the CLI fails on is listed in `skipped` with
its reason.

To re-check one scene: `POST /scenes/<SID>/review` with `{"mode": "deep"}`.

## Step 4: Interpret results

```json
{
  "video_id": "<VID>",
  "mode": "light",
  "orientation": "HORIZONTAL",
  "overall_score": 7.9,
  "verdict": "good",
  "scenes_reviewed": 10,
  "scenes_skipped": 0,
  "skipped": [],
  "scene_reviews": [
    {
      "scene_id": "abc-123",
      "overall_score": 8.5,
      "verdict": "good",
      "dimensions": {
        "character_consistency": 9.0,
        "prompt_adherence": 8.5,
        "motion_quality": 8.0,
        "visual_fidelity": 8.5,
        "temporal_coherence": 8.0,
        "composition": 9.0
      },
      "errors": [{"severity": "MINOR", "time_range": "4s-5s", "description": "Slight motion blur"}],
      "fix_guide": "Acceptable as-is. If re-generating, add 'sharp focus, crisp motion' to prompt.",
      "usable_segments": [
        {"time_range": "0s-4s", "score": 9.0},
        {"time_range": "5s-8s", "score": 8.5}
      ],
      "frames_analyzed": 32,
      "fps_used": 4,
      "has_critical_errors": false,
      "provider": "claude"
    }
  ]
}
```

Map `scene_id` back to `display_order` with the scenes list from Step 2.

### Scoring Dimensions

| Dimension | Weight | What it measures |
|-----------|--------|------------------|
| Character Consistency | 25% | Characters match refs across frames |
| Prompt Adherence | 20% | Video matches prompt description |
| Motion Quality | 20% | Smooth motion, no artifacts |
| Visual Fidelity | 15% | Resolution, clarity, no banding |
| Temporal Coherence | 10% | Consistent lighting/shadows across frames |
| Composition | 10% | Framing matches camera direction |

`overall_score = sum(dimension_score * weight)`

### Verdict Scale

| Score | Verdict | Action |
|-------|---------|--------|
| 9.0–10.0 | Excellent | Ship as-is |
| 7.5–8.9 | Good | Usable, minor polish optional |
| 6.0–7.4 | Acceptable | Cut usable segments, regen weak parts |
| 4.0–5.9 | Poor | Regen scene image first, then video |
| 0–3.9 | Unusable | Rewrite prompt + regen from scratch |

Each error carries a `severity`: `CRITICAL`, `HIGH` or `MINOR`. Any `CRITICAL` error caps
`character_consistency` at 3.0 and the overall score at 5.9 (verdict poor or unusable) (`has_critical_errors: true`). See **Known AI
Video Errors** below. If a `fix_guide` suggests upscaling: not available in Scenewright (Flow's UI has
no video upscale); regenerate instead.

## Step 5: Act on results

Regenerating spends Flow credits: confirm with the user before you queue anything.

Before queuing: `GET /queue` must show `extension_connected: true` and `pause.paused: false`, the
project must be linked to its Flow project (`GET /projects/<PID>/flow-project`), and the Flow project
tab must be open. Pipelines answer 202 `{queued, skipped}`; the extension clicks one job at a time in
the visible Flow tab with 20-45 s gaps between submits, and by default up to 4 click jobs (images or videos) are in flight at once. Check `GET /queue`, `GET /jobs?project_id=<PID>` and the
scene's status fields every 30-60 s; never write polling loops. If Flow shows a warning, the queue
pauses and only the user resumes it (`scenewright queue resume`) after checking the Flow tab.

### Poor / Unusable scenes
Regenerate the scene image first, then the video:

```bash
# Redo one scene image (click driver: one real click on Generate)
curl -s -X POST http://127.0.0.1:8787/videos/<VID>/scene-images \
  -H 'Content-Type: application/json' \
  -d '{"orientation": "HORIZONTAL", "scene_ids": ["<SID>"], "force": true, "driver": "click"}'
```

Images take `driver` `agent` (default: one Flow Agent message per batch of up to 10 images, verified
afterwards, mismatches re-made with `click`) or `click` (one click per image, best for redoing a
single image). CONTINUATION scenes are always `click` edits of the parent's image.

A new image does not re-queue the video by itself. When the image is `COMPLETED`, regenerate the
video (videos are always `click`):

```bash
curl -s -X POST http://127.0.0.1:8787/videos/<VID>/scene-videos \
  -H 'Content-Type: application/json' \
  -d '{"orientation": "HORIZONTAL", "duration_s": 8, "scene_ids": ["<SID>"], "force": true}'
```

Use the same `duration_s`, `mode` and `model_label` the scene was made with (see `/sw-gen-videos`).

### Acceptable with good segments
Note `usable_segments` time ranges for manual editing. Build the film with `/sw-concat` or
`/sw-concat-fit-narrator`; trim by hand in post if needed.

### Character drift (low `character_consistency`)
- Verify all entity reference images have a `media_id` (UUID):
  `GET /projects/<PID>/entities`
- Check reference titles are unique: `GET /projects/<PID>/flow-assets` flags `duplicate_title`
  (references are matched by Flow asset title). The user renames one in Flow, then record it with
  `PATCH /flow-assets/<ASSET_ID>` `{"title": "..."}`.
- Re-anchor the appearance by regenerating the scene image with its references (as above).
  Not available in Scenewright: a separate EDIT_IMAGE request on any scene; edits happen only for
  CONTINUATION scenes, which are made as edits of the parent image.

### After fixes
Run the review again to verify improvements:
```bash
curl -s -X POST http://127.0.0.1:8787/videos/<VID>/review \
  -H 'Content-Type: application/json' \
  -d '{"mode": "deep", "scene_ids": ["<SID>"]}'
```

If a job fails (`error_code` on `GET /jobs?project_id=<PID>`), retrying is the user's decision
(`POST /jobs/<JOB_ID>/retry`); send them to `/sw-doctor`.

## Modes

- **light** (default): 4 frames/second → 32 frames per 8 s video. Fast, good for an initial scan to
  identify problem scenes.
- **deep**: 8 frames/second → 64 frames per 8 s video. Thorough, catches subtle artifacts and motion
  issues. Use before final export.

(`REVIEW_FPS_LIGHT` / `REVIEW_FPS_DEEP` change the rates on the server; `REVIEW_MAX_FRAMES`, default 64, caps the frames per scene, and `REVIEW_SHEET_COLS` / `REVIEW_SHEET_ROWS`, default 3, set the contact-sheet grid.)

## Output Summary

Print a table after the review completes:

```
Scene | Order | Score | Verdict    | Errors | Usable Segments
------|-------|-------|------------|--------|----------------
s-1   | 0     | 8.5   | good       | 1      | 0s-4s(9.0), 5s-8s(8.5)
s-2   | 1     | 6.2   | acceptable | 2      | 3s-5s(7.0)
s-3   | 2     | 9.1   | excellent  | 0      | full
s-4   | 3     | 3.8   | unusable   | 5      | none
...
Total: 6.9/10 | 4 scenes reviewed | 0 skipped
```

Then print recommended actions:
- Excellent/Good → "Ready for `/sw-concat-fit-narrator <VID>` (or `/sw-concat <VID>`)"
- Acceptable → "Note usable segments, trim in post"
- Poor/Unusable → "Run `/sw-gen-images` for these scenes with force, then `/sw-gen-videos`"

## Known AI Video Errors

Battle-tested error catalog. The reviewer flags these in `errors` with a severity.

### CRITICAL (character_consistency capped at 3, overall at 5.9)

| # | Error | Description | When it happens |
|---|-------|-------------|-----------------|
| 1 | Character Drift | Character morphs mid-video (extra limbs, breed changes) | Common after 3–4s |
| 2 | Breed Swap | Similar characters get mixed up | Common in multi-character scenes |
| 3 | Role Reversal | Wrong character performs the action | ~50% of action scenes |
| 4 | Brand Logo | AI generates real brand logos | Any scene with objects/signage |
| 5 | Character Count | Wrong number of characters rendered | Crowd or paired scenes |

Any CRITICAL error → overall capped at 5.9 (poor or unusable). Rewrite prompt + regen from scratch.

### HIGH (Needs trim/regen, score 4–6)

| # | Error | Description | When it happens |
|---|-------|-------------|-----------------|
| 6 | Camera Drift | Sudden unwanted zoom or rotation | ~60% of scenes after 4s |
| 7 | Object Morph | Held items change shape mid-video | Action scenes with props |
| 8 | Reverse Motion | Character does then undoes the action | ~30% of motion scenes |
| 9 | Human Hands | Anthropomorphic characters get human hands | Animal/creature characters |
| 10 | Scale Break | Characters change size relative to environment | Dynamic movement scenes |

HIGH errors → note `usable_segments` before the error timestamp. Trim or regen.

### MINOR (Acceptable, score 7–8)

| # | Error | Description |
|---|-------|-------------|
| 11 | Prop Count | Small props change in number |
| 12 | Clothing Detail | Texture or pattern shifts |
| 13 | Background Blur | Garbled signage or background text |
| 14 | Accessory Loss | Small items (earrings, accessories) appear/disappear |

MINOR errors → acceptable for most use cases. Polish optional.

### Prompt Healing (agent-run loop for scores < 7.5; the server does not do this)

Any scene scoring below 7.5 goes through diagnostic healing and regeneration, **capped at 2 cycles
per scene**. Ask the user once to approve the loop (it spends Flow credits).

1. **Extract error vectors from `errors`:**
   - If an error mentions `Camera Drift`: append `locked-off static camera, subtle smooth tracking` to the camera sentence.
   - If an error mentions `Character Drift`: append `strictly preserves identical facial bone structure and eye color from reference`.
   - If an error mentions `Object/Anatomy Morph`: append `natural realistic anatomy, five distinct fingers, rigid solid weapon hilt`.
   - If an error mentions `Reverse Motion / Jerk`: append `continuous linear motion, fluid steady trajectory without backward hitch`.

2. **Update the scene prompt:**
   ```bash
   curl -s -X PATCH http://127.0.0.1:8787/scenes/<SID> \
     -H 'Content-Type: application/json' \
     -d '{"video_prompt": "<healed_video_prompt>"}'
   ```

3. **Re-queue the scene's video with `force`:**
   ```bash
   curl -s -X POST http://127.0.0.1:8787/videos/<VID>/scene-videos \
     -H 'Content-Type: application/json' \
     -d '{"orientation": "HORIZONTAL", "duration_s": 8, "scene_ids": ["<SID>"], "force": true}'
   ```
   (Same `duration_s`, `mode` and `model_label` as the original. For chained scenes add `"chain": true`
   and keep `transition_prompt` consistent.)

4. **Wait and re-review:** check `GET /jobs?project_id=<PID>` every 30-60 s until the job is done
   and the scene's `<ori>_video_status` is `COMPLETED`, then `POST /scenes/<SID>/review`. Stop after
   the second cycle and report the scene to the user if it still scores below 7.5.

---

## Cost Note

Each scene review = 1 call of the review CLI with N frames (on contact sheets).
- Light mode (32 frames/scene): cheapest
- Deep mode (64 frames/scene): ~2x light mode

Reviewing a full video (10 scenes, deep) ≈ 10 CLI calls. Review light first, then deep only on
scenes flagged as poor/acceptable (`scene_ids`). The `manual` path costs nothing beyond your own work.
