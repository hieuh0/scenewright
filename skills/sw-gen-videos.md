---
name: sw-gen-videos
description: Queue one video per scene of a video in the linked Flow project (image-to-video, reference or text modes) with a chosen model, duration and resolution; run after /sw-gen-images.
---

Generate videos for all scenes in a video.

Usage: `/sw-gen-videos <project_id> <video_id> --duration <seconds> [--mode first_frame|first_last|reference|text] [--model "<model label>"] [--resolution 720p|360p] [--driver click]`

## Driver

Videos always use the `click` driver: the extension fills the composer and makes one real click on Generate per video. `--driver` is accepted for symmetry with the image skills, but `click` is the only valid value (Flow Agent is verified for images only) and the body has no `driver` key and rejects unknown keys with 400, so do not send one.

## Model, duration, mode

`--model` takes a Flow UI label, sent as `model_label`; without it the default video model from `GET /models` is used (see `/sw-change-model`).

`duration_s` is required and must be one the model offers in the Flow UI, otherwise the call fails with 400:

| Model label | Allowed `duration_s` |
|---|---|
| `Veo 3.1 - Lite` | 8 (it has no length control) |
| `Omni 1.2 Flash` | any whole number 3-15 |

`mode`:
- `first_frame` (default) — image-to-video from the scene's image.
- `reference` — Omni 1.2 Flash or Veo 3.1 - Lite: the scene's `character_names` (their Flow characters, else their reference images) plus the scene image if it exists, at most 7. Characters not mentioned in the prompt are attached as ingredients.

**Mentions work in every mode.** Write `@Mai`, `@Bim` in `video_prompt` (or `transition_prompt` for `first_last`) where a character acts or speaks: the driver types each as a Flow mention, which ties that part of the prompt to the character's look and voice. This is the only way to bring a character into `first_frame`, `first_last` and `text` videos (Frames mode has no ingredient button). An `@name` without a Flow character stays plain text.

**Character voices: use `Omni 1.2 Flash` for dialogue.** Omni speaks each mentioned character in its Flow voice (seen 04/12 and 09/12: a deep custom voice came out deep, about 120-155 Hz). `Veo 3.1 - Lite` says the lines but not in the characters' voices, and may drift from their look (same prompt, 09/12: the grandfather lost his glasses and outfit and spoke about 200-235 Hz).
- `text` — prompt only, no image.
- `first_last` — start + end frame; use `/sw-gen-chain-videos` for that.

`resolution`: `720p` (default) or `360p`.

## Step 0: Detect orientation

```bash
curl -s http://127.0.0.1:8787/videos/<VID>
```

Read `orientation` as `ORI`; `ori` is its lowercase form for scene fields (`${ori}_video_status`). **NEVER hardcode VERTICAL or HORIZONTAL.**

## Step 1: Pre-check — queue, Flow link, scene images

```bash
curl -s http://127.0.0.1:8787/queue
curl -s http://127.0.0.1:8787/projects/<PID>/flow-project
curl -s http://127.0.0.1:8787/videos/<VID>/scenes
```

- `extension_connected: true` and `pause.paused: false`; the project has a `flow_project_id` and that Flow project is open in the Chrome tab.
- For `first_frame`: **ABORT** if any scene is missing a UUID `${ori}_image_media_id` or `${ori}_image_status != "COMPLETED"`. Tell user to run `/sw-gen-images` first.
- Credits: each submit is checked against `max_credits_per_job`; if Flow shows no cost, `credit_cost_estimates["<model label>"]` must be set (`/sw-change-model`) or the job fails with `CREDIT_COST_UNKNOWN`.

## Step 2: Filter scenes needing video

Scenes with `${ori}_video_status == "COMPLETED"` are skipped unless `force: true`.

## Step 3: Queue ALL videos at once

One call queues every scene; the extension submits one at a time in the visible Flow tab with random 20-45 s gaps, and up to 4 videos of the project render at once, so 4 scenes take about as long as one. Video generation takes 2-5 minutes per scene. Scenes whose prompts are identical cannot render together: the second waits for the first, so give every scene its own prompt. Nothing is generated inside the HTTP call.

```bash
curl -s http://127.0.0.1:8787/videos/<VID>/scene-videos -X POST -H 'Content-Type: application/json' \
  -d '{"orientation": "<ORI>", "duration_s": 8, "mode": "first_frame", "resolution": "720p", "model_label": "Veo 3.1 - Lite"}'
```

Optional body fields: `scene_ids` (default: all), `force`.

The answer (HTTP 202) is `{"queued": [jobs], "skipped": [{"id", "reason"}]}`. Skip reasons:

| Reason | Meaning |
|---|---|
| `a video is already queued` | Slot PROCESSING or an open request exists |
| `scene already has a video (use force to regenerate)` | COMPLETED and no `force` |
| `scene image is not in Flow yet` | `first_frame` without the scene image in Flow — run `/sw-gen-images` |
| `reference mode needs at least one reference image` | `reference` with no refs and no scene image |
| `unknown entity ...` / `... has no reference image in Flow yet` / `... is not unique ...` | `reference` mode reference problems (see `/sw-gen-refs`) |
| `scene has no video prompt` | No `video_prompt` and no `prompt` |
| `the Flow title "<title>" (<name>) is shared with another image in the project; ...` | Two Flow images share a title: rename one in Flow, then `PATCH /flow-assets/<id>` with its new title |

The prompt sent is `video_prompt`, otherwise `prompt` (clear a field with `null`: an empty string does not fall back).

Watch progress every 30-60 s — no polling scripts or loops:

```bash
curl -s http://127.0.0.1:8787/queue
curl -s "http://127.0.0.1:8787/jobs?project_id=<PID>"
```

If the queue pauses (unusual-activity warning, captcha, extension warning), stop: the user checks the Flow tab and resumes (`scenewright queue resume` or `POST /queue/resume` with `{"confirm": true}`). Never resume automatically, never solve captchas.

## Step 4: Verify

```bash
curl -s http://127.0.0.1:8787/videos/<VID>/scenes
```

Failed scenes: read `error_code` from `GET /jobs?project_id=<PID>` and send the user to `/sw-doctor`. Retrying is the user's decision: `POST /jobs/<JOB_ID>/retry` or re-run Step 3 with `"force": true` and `scene_ids`.

## Step 5: Output

Print results table:
| Scene | Order | video_status | video_media_id | video_url (local file) |
|-------|-------|-------------|---------------|-----------|

Print: "All videos ready. Run /sw-concat <VID> to merge."

## Important rules

- **GENERATE vs REGENERATE:** COMPLETED scenes are skipped. To regenerate, pass `"force": true` with the `scene_ids`.
- **No upscale:** Not available in Scenewright: Flow's UI has no video upscale (`POST /videos/<VID>/upscale` always answers 422).
- **Chain video prompt rule (CRITICAL):** Chain scenes use `transition_prompt` for video generation, NOT `video_prompt`, because the video transitions from the current scene's image to the next scene's image — use `/sw-gen-chain-videos` for them. When fixing chain scene videos, always update `transition_prompt`. The server picks the prompt by mode, not by `chain_type`: `first_last` (and `chain`) uses `transition_prompt`, every other mode uses `video_prompt`.
- **Chain cascade (CRITICAL):** When regenerating a scene that has CONTINUATION children, you MUST also regenerate images + videos for all descendants in the chain. The child's image was edited from the parent's old image — if the parent changes, the child's start frame won't match the parent's end frame.
  - Walk the full chain to the leaf: `parent_scene_id` links form the chain
  - Regen child images **wave by wave** with `/sw-gen-images` and `force` (each child depends on its parent's new image existing in Flow)
  - The end frame is picked automatically from the next scene's newest image when the chain video is queued — no field to update
  - After all images complete, regen the **parent video too** with `/sw-gen-chain-videos` (so its end frame matches the child's new start image)
  - Then regen videos for all children
  - **Always proactively propose this cascade to the user** — don't wait for them to notice the mismatch
