---
name: sw-review-board
description: Review a video's scenes chain by chain (API side of the review board: scene list, contact sheets, hand scores, regenerate) and point to the Scenewright dashboard for the visual board; use to collect per-scene feedback and act on it.
---

Review a video's scenes for visual feedback on scene chains.

Usage: `/sw-review-board [<video_id>]`

## What it does

The visual review board is part of the Scenewright dashboard app (`apps/dashboard`,
served by the server at `http://127.0.0.1:8787/dashboard/` after `pnpm build`). There you:
- See all scenes grouped by chain
- Play scene videos inline
- Rate scenes: Good / Redo / Skip
- Write text feedback per scene
- Export feedback as JSON

This skill is the API side of the same board. It resolves the video, lists the
scenes by chain, builds contact sheets and records hand scores, and carries out
the feedback (regenerate images or videos). Use it without the dashboard, or to
act on feedback exported from it.

Not available in Scenewright: the old standalone review server and its port.

## Steps

### 1. Resolve current `video_id`

Priority order — stop at first match:

a. **Explicit arg** — if user passed `<video_id>` to the skill, use that.

b. **Active project** — read `GET /active-project`:
```bash
curl -s http://127.0.0.1:8787/active-project
# project_id, project_name, video_id, orientation
```

c. **No active project / no video_id** — list projects and ask user to pick:
```bash
curl -s "http://127.0.0.1:8787/projects?status=ACTIVE" | python3 -c "
import sys, json
for p in json.load(sys.stdin)[:10]:
    print(f\"  {p['id']}  {p.get('name','-')}\")"
```
Then `PUT /active-project` with the chosen `project_id` and re-resolve
(or list its videos with `GET /projects/<PID>/videos`).

If still empty, abort: "No active project. Run /sw-switch-project <PID> first."

### 2. Load the scenes, grouped by chain

```bash
curl -s http://127.0.0.1:8787/videos/<VID>/scenes
```

Scenes come in `display_order`. A chain starts at a `ROOT` (or `INSERT`) scene;
each `CONTINUATION` scene points at its parent with `parent_scene_id`. Print one
block per chain:

```
Chain 1
  #0  ROOT          img: COMPLETED  vid: COMPLETED  <prompt, 50 chars>
  #1  CONTINUATION  img: COMPLETED  vid: FAILED     <prompt, 50 chars>
Chain 2
  #2  ROOT          img: PENDING    vid: PENDING    <prompt, 50 chars>
```

Use the video's orientation to pick the fields (`vertical_*` or `horizontal_*`):
`*_image_status`, `*_video_status`, and the local files `*_image_url`,
`*_video_url` (open them with the Read tool or a local player).

### 3. Contact sheets for hand review (optional)

```bash
curl -s -X POST http://127.0.0.1:8787/videos/<VID>/review-sheets \
  -H 'Content-Type: application/json' \
  -d '{"mode": "light", "orientation": "VERTICAL", "scene_ids": ["<SID>"]}'
```

- Omit `scene_ids` for every scene; `mode` is `light` (fewer frames) or `deep`.
- The answer lists `sheets` per scene (image paths, `n_frames`, `fps`, and the
  review `prompt` with the scoring rubric) and `skipped` scenes without a local clip.
- Look at each sheet with the Read tool and score it following that prompt.

### 4. Record the scores

```bash
curl -s -X POST http://127.0.0.1:8787/videos/<VID>/review-submit \
  -H 'Content-Type: application/json' \
  -d '{
    "mode": "light",
    "orientation": "VERTICAL",
    "scores": [{
      "scene_id": "<SID>",
      "dimensions": {"character_consistency": 8, "prompt_adherence": 7, "motion_quality": 6,
                     "visual_fidelity": 8, "temporal_coherence": 7, "composition": 8},
      "errors": [{"severity": "HIGH", "time_range": "2.0-3.5s", "description": "hand morphs"}],
      "usable_segments": [{"time_range": "0.0-2.0s", "score": 8}],
      "n_frames": 16,
      "fps": 4
    }]
  }'
```

Scores are 0-10; `severity` is `CRITICAL`, `HIGH` or `MINOR`. Copy `n_frames` and
`fps` from the sheet answer. The result has an `overall_score` and `verdict` per
scene and for the video. For an AI review instead of hand scores, use
`/sw-review-video` (its CLI is chosen with `/sw-change-provider`).

### 5. Confirm to user

```
Review board for <project_name>
- Video ID: <VID>
- Scenes: <N> in <C> chains
- Files: local, under the project output dir
- Visual board: the Scenewright dashboard app (apps/dashboard)
```

## After feedback

When the user shares feedback (tags from the dashboard board, exported JSON, or a
list in chat), parse it and execute per scene:

- `good` → no action
- `skip` → no action now (the user chose not to judge this scene)
- `redo` → read the feedback text to decide what to regenerate: the image (and then its
  video), only the video, or a prompt change first. The dashboard does not record which, so
  ask the user when the text does not say

Check first: `GET /queue` shows `extension_connected: true` and
`pause.paused: false`, and the project's Flow tab is open.

### Update the prompt (for `edit`, or when the feedback names a fix)

```bash
curl -s -X PATCH http://127.0.0.1:8787/scenes/<SID> \
  -H 'Content-Type: application/json' \
  -d '{"image_prompt": "<revised image prompt>", "video_prompt": "<revised video prompt>"}'
```

### Regenerate images

```bash
curl -s -X POST http://127.0.0.1:8787/videos/<VID>/scene-images \
  -H 'Content-Type: application/json' \
  -d '{"orientation": "VERTICAL", "scene_ids": ["<SID>"], "force": true, "driver": "click"}'
```

`force: true` regenerates scenes that already have an image. Use `driver: click`
for single redos (one real click per image); `agent` suits many scenes at once.
CONTINUATION scenes are always redone as `click` edits of their parent's image.

### Regenerate videos

```bash
curl -s -X POST http://127.0.0.1:8787/videos/<VID>/scene-videos \
  -H 'Content-Type: application/json' \
  -d '{"orientation": "VERTICAL", "duration_s": 8, "scene_ids": ["<SID>"], "force": true}'
```

Videos are always `click`. `duration_s` is required (Veo 3.1 - Lite: 8 only; Omni 1.2 Flash: 3-15). A
new image makes the old video stale: regenerate the video after its image.

Both pipelines answer 202 `{queued, skipped}`. Watch progress every 30-60 s with
`GET /queue` and `GET /jobs?project_id=<PID>`, and the scene status fields; never
write a polling loop. On a queue pause or a failed job, stop and send the user to
`/sw-doctor`.

Use `/sw-gen-images` or `/sw-gen-videos` for the full regeneration workflow and
prompt rules.
