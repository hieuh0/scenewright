---
name: sw-gen-images
description: Queue scene images for a video in the linked Flow project (ROOT and INSERT scenes with entity references, CONTINUATION scenes as edits of their parent) wave by wave; run after /sw-gen-refs and before /sw-gen-videos.
---

Generate scene images for all scenes in a video.

Usage: `/sw-gen-images <project_id> <video_id> [--driver agent|click] [--model "<model label>"]`

If not provided, ask or list projects (`GET /projects`) and videos (`GET /projects/<PID>/videos`).

## Driver (optional)

No `--driver` (default): the server picks per scene. Scenes that show a Flow character (in `character_names` or as an `@Name` mention) go to `click`, because Flow Agent cannot attach a Flow character. So do scenes whose reference image has another shape than the image asked for (a landscape location in a VERTICAL scene), because Flow Agent draws them in the reference's shape (seen twice, 11/12); `click` sets the aspect in Flow's settings. Every other scene goes to `agent`. Leave the driver out unless you need one.

`--driver agent`: Flow Agent gets one message per batch of up to 10 images, sent with one real Enter press; results are verified afterwards and missing or mismatched images are re-made automatically with `click`.

`--driver click`: the extension fills the composer and makes one real click on Generate per image. Use it to redo single images or when you need tight control.

CONTINUATION scenes are always `click` edits whatever you pass (the server forces it; Flow Agent is verified for new images only).

`--model` takes a Flow UI label (e.g. `"Nano Banana Pro"`, sent as `model_label`); default comes from `GET /models`.

## Step 0: Detect orientation

```bash
curl -s http://127.0.0.1:8787/videos/<VID>
```

Read `orientation` (`VERTICAL` or `HORIZONTAL`) as `ORI`; `ori` is its lowercase form for scene fields (`${ori}_image_status`, `${ori}_image_media_id`). If it is null, ask the user and store it with `PATCH /videos/<VID>`. **NEVER hardcode VERTICAL or HORIZONTAL.**

## Step 1: Pre-check — queue, Flow link and references

```bash
curl -s http://127.0.0.1:8787/queue
curl -s http://127.0.0.1:8787/projects/<PID>/flow-project
curl -s http://127.0.0.1:8787/projects/<PID>/entities
curl -s http://127.0.0.1:8787/projects/<PID>/flow-assets
```

- `extension_connected: true` and `pause.paused: false`; otherwise stop.
- `flow_project_id` is set and that Flow project is open in the Chrome tab.
- **ABORT** if an entity named in a scene's `character_names` has neither a Flow character (`GET /projects/<PID>/flow-characters`) nor a reference image (`media_id`). Tell the user to make its Flow character or run `/sw-gen-refs <PID>` first. An entity with a Flow character needs no reference image when the driver is left out or is `click`.
- References are attached by Flow asset **title**. A reference flagged `duplicate_title` makes its scenes skip: the user renames one in Flow and records it with `PATCH /flow-assets/<ASSET_ID>` `{"title": "..."}`.
- If Flow shows no credit cost for the model, `credit_cost_estimates["<model label>"]` must exist (`/sw-change-model`), otherwise jobs fail with `CREDIT_COST_UNKNOWN`.

## Step 2: Get scenes and classify by chain_type

```bash
curl -s http://127.0.0.1:8787/videos/<VID>/scenes
```

Scenes with `${ori}_image_status == "COMPLETED"` are skipped unless you pass `force: true`.

**Classify into waves by dependency depth:**

| Wave | Condition | How it is made |
|------|-----------|-------------|
| 1 | `chain_type` ROOT or INSERT (no parent to edit) | New image, `driver` as chosen, entity refs attached |
| 2 | `chain_type == "CONTINUATION"` and parent is in Wave 1 | Edit of the parent's image, `click` |
| 3 | `chain_type == "CONTINUATION"` and parent is in Wave 2 | Edit of the parent's image, `click` |
| N | Parent is in Wave N-1 | Edit of the parent's image, `click` |

Build the wave map by walking the `parent_scene_id` chain. Scenes in the same wave are independent.

**Why edits for CONTINUATION?** Instead of generating a brand-new image (low consistency), the parent scene's finished image is edited in Flow with this scene's prompt. This produces visually continuous frames — same environment, lighting, and character positioning evolve naturally rather than being regenerated from scratch.

## Step 3: Queue wave by wave

The pipeline itself enforces the waves: one call queues every scene it can and reports the rest in `skipped`. The extension clicks one job at a time in the visible Flow tab with random 20-45 s gaps between submits; up to 4 `click` images render at once (a Flow Agent batch and CONTINUATION edits run alone). Scenes with identical prompts wait for each other. Nothing is generated inside the HTTP call.

```bash
curl -s http://127.0.0.1:8787/videos/<VID>/scene-images -X POST -H 'Content-Type: application/json' \
  -d '{"orientation": "<ORI>"}'
```

Optional body fields: `driver` (default: chosen per scene, see Driver), `scene_ids` (default: all scenes of the video), `force`, `model_label`.

The answer (HTTP 202) is `{"queued": [jobs], "skipped": [{"id", "reason"}]}`. What is skipped and why:

| Reason | Meaning |
|---|---|
| `an image is already queued` | The slot is PROCESSING or an open request exists |
| `scene already has an image (use force to regenerate)` | COMPLETED and no `force` |
| `scene has no prompt` | Neither `image_prompt` nor `prompt` is set |
| `parent scene image is not in Flow yet; generate the parent first` | CONTINUATION whose parent image does not exist in Flow yet — the next wave |
| `unknown entity "<name>"` | A `character_names` entry matches no entity of the project |
| `"<name>" has no reference image in Flow yet` | Run `/sw-gen-refs` |
| `"<name>" is a Flow character with no reference image; ... use driver "click"` | Leave `driver` out or send `"click"` |
| `the Flow title of "<name>"'s reference is not unique; ...` | Rename in Flow, then `PATCH /flow-assets/<ASSET_ID>` |

### Wave 1 — ROOT and INSERT scenes

The first call queues them with every resolved reference (by Flow title) of the scene's `character_names` (click jobs attach an entity's Flow character instead when it has one); a scene with no `character_names` is generated from its prompt alone. The prompt is `image_prompt` if set, otherwise `prompt`. Scenewright does not cap the number of attached references; keep `character_names` to the entities that actually appear.

Watch progress every 30-60 s — no polling scripts or loops:

```bash
curl -s http://127.0.0.1:8787/queue
curl -s "http://127.0.0.1:8787/jobs?project_id=<PID>"
curl -s http://127.0.0.1:8787/videos/<VID>/scenes
```

### Wave 2+ — CONTINUATION scenes

Once the parent wave is COMPLETED, send the same call again (no `force`): finished scenes are skipped, and CONTINUATION scenes whose parent image now exists in Flow are queued as `click` edits. The source is the parent's newest image asset in this orientation, picked by its Flow title; the scene's prompt is the edit instruction, sent unchanged (write it as described in `/sw-create-project`, CONTINUATION Image Prompt Rule). Entity references are **not** attached to edits — consistency comes from the parent image.

Repeat until `skipped` holds nothing but scenes that are already done.

**Tip:** If a video has no CONTINUATION scenes (all ROOT), this collapses to a single wave.

If the queue pauses (unusual-activity warning, captcha, extension warning, Flow Agent error), stop: the user checks the Flow tab and resumes (`scenewright queue resume` or `POST /queue/resume` with `{"confirm": true}`). Never resume automatically, never solve captchas.

## Step 4: Verify

```bash
curl -s http://127.0.0.1:8787/videos/<VID>/scenes
```

Every scene needs `${ori}_image_status == "COMPLETED"` and a UUID `${ori}_image_media_id` (read from the Flow `/edit/<uuid>` link); `${ori}_image_url` is the local file. If any media id is not a UUID, run `/sw-fix-uuids`.

Scenes left `FAILED`: read the job's `error_code` in `GET /jobs?project_id=<PID>` and send the user to `/sw-doctor`. `UNSAFE_GENERATION` / `MINOR_INPUT_IMAGE`: follow the per-scene escalation in `/sw-create-project`. Retrying is the user's decision: `POST /jobs/<JOB_ID>/retry` (default `click`) or re-run Step 3 with `"force": true` and `scene_ids`.

## Step 5: Output

Print results table:
| Scene | Order | chain_type | made as | image_status | media_id (UUID) |
|-------|-------|-----------|---------|-------------|----------------|

Print: "All scene images ready. Run /sw-gen-videos <PID> <VID> to generate videos."

## Important rules

- **GENERATE vs REGENERATE:** COMPLETED scenes are skipped. Pass `"force": true` (with `scene_ids`) to make a fresh image.
- **Cascade on regen (manual):** Scenewright does not clear anything downstream. After regenerating a scene image, its video no longer matches — regenerate it with `/sw-gen-videos` and `force`. For CONTINUATION chains, regenerating a parent also invalidates all children — re-run this skill with `force` and the children's `scene_ids`, one wave at a time (each child edits the parent's newest image).
- **CONTINUATION edits:** always `click`, source = parent's image found by Flow title, no extra references.
- **Wave ordering is critical:** A CONTINUATION scene is never queued before its parent's image exists in Flow; the pipeline skips it and tells you so.
- **Mixed chains:** A video can have multiple independent chains (e.g., interview scenes as ROOT, cinematic scenes as CONTINUATION chains). Each chain resolves independently within the wave system.
