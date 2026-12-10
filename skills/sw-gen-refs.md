---
name: sw-gen-refs
description: Queue reference images for every entity of a project (characters, locations, props) in the linked Flow project and fix safety-filter failures; run after /sw-create-project and before /sw-gen-images.
---

Generate reference images for all entities in a project.

Usage: `/sw-gen-refs <project_id> [--driver agent|click] [--model "<model label>"]`

If no project_id provided, use `GET /active-project` or list projects via `GET /projects`.

## Driver (optional)

`--driver agent` (default): Flow Agent gets one message per batch of up to 10 images (`batch_size` in `GET /queue/config`), sent with one real Enter press; every result is verified afterwards, and missing or mismatched images are re-made automatically with `click`.

`--driver click`: the extension fills the composer and makes one real click on Generate per image. Use it to redo single images or when you need tight control.

`--model` takes a Flow UI label (e.g. `"Nano Banana Pro"`) and is sent as `model_label`; without it the default image model from `GET /models` is used (see `/sw-change-model`).

## Step 1: Check the queue and the Flow link

```bash
curl -s http://127.0.0.1:8787/queue
```
Must have `extension_connected: true` and `pause.paused: false`. Abort if not (paused = a person must check the Flow tab and resume; never resume yourself).

```bash
curl -s http://127.0.0.1:8787/projects/<PID>/flow-project
```
`flow_project_id` must not be null (link it with `PUT /projects/<PID>/flow-project`, see `/sw-create-project`), and that Flow project must be open in the Chrome tab.

Credits: every submit is checked against `max_credits_per_job`. If Flow shows no cost for the image model, `credit_cost_estimates["<model label>"]` must be set (`PATCH /queue/config`, see `/sw-change-model`) or the job fails with `CREDIT_COST_UNKNOWN`.

## Step 2: Get entities

```bash
curl -s http://127.0.0.1:8787/projects/<PID>/entities
```

Entities with a Flow character, or one being made (see Stage 0a of `/sw-pipeline`), are skipped by default: Flow draws them from their look and scenes attach the Flow character. Name one in `entity_ids` to make a reference anyway.

Entities that already have a `media_id` (a UUID `xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx`, read from the Flow `/edit/<uuid>` link) are done; the pipeline skips them unless you pass `force: true`. Each entity also needs an `image_prompt` (built by the server at creation; set one with `PATCH /entities/<EID>` if it is empty).

**Orientation by entity type (automatic):** characters, creatures, visual_assets, generic_troops, factions → **portrait** (VERTICAL). Locations → **landscape** (HORIZONTAL).

**GENERATE vs REGENERATE:** without `force` an entity that has a `media_id` is skipped. With `"force": true` a fresh reference is made for it.

## Step 3: Queue ALL references at once

One call queues everything; the extension then works in the visible Flow tab one click at a time with random 20-45 s gaps between submits (up to 4 `click` images render at once; a Flow Agent batch runs alone). Nothing is generated inside the HTTP call.

```bash
curl -s http://127.0.0.1:8787/projects/<PID>/reference-images -X POST -H 'Content-Type: application/json' \
  -d '{"driver": "agent"}'
```

Optional body fields: `entity_ids` (default: all linked entities), `force`, `model_label`.

The answer (HTTP 202) is `{"queued": [jobs], "skipped": [{"id", "reason"}]}`. Skip reasons: `entity has no image_prompt`, `a reference image is already queued`, `entity already has a reference image (use force to regenerate)`, `entity has a Flow character; it needs no reference image`.

Watch progress every 30-60 s — do not write polling scripts or loops:

```bash
curl -s http://127.0.0.1:8787/queue
curl -s "http://127.0.0.1:8787/jobs?project_id=<PID>"
```

Wait until no job of this project is queued or running. A job that ends `FAILED` carries an `error_code`.

If the queue pauses (unusual-activity warning, captcha, extension warning, Flow Agent error), stop. The user checks the Flow tab and resumes (`scenewright queue resume` or `POST /queue/resume` with `{"confirm": true}`). Never resume automatically and never solve captchas.

## Step 4: Verify

```bash
curl -s http://127.0.0.1:8787/projects/<PID>/entities
curl -s http://127.0.0.1:8787/projects/<PID>/flow-assets
```

Print results table:
| Entity | Type | media_id | Flow title | Status |
|--------|------|----------|-----------|--------|

All entities must have a UUID `media_id`; `reference_image_url` is the local file in the project output folder. References are matched by their Flow asset **title** when scenes use them. If an asset is flagged `duplicate_title`, ask the user to rename one of them in Flow, then record the new title:

```bash
curl -s http://127.0.0.1:8787/flow-assets/<ASSET_ID> -X PATCH -H 'Content-Type: application/json' -d '{"title": "<new title from Flow>"}'
```

If any job failed, report its `error_code` and send the user to `/sw-doctor`. Retrying is the user's decision: `POST /jobs/<JOB_ID>/retry` (default `click`) or re-run Step 3 with `force: true` for those `entity_ids`.

## Step 5: Troubleshoot UNSAFE_GENERATION failures

If any jobs failed with `error_code: UNSAFE_GENERATION`, the AI safety filter flagged the character's appearance (typically recognizable political/public figures). Fix with progressive de-identification:

### Round 1: Left-side profile

For each failed entity, rewrite `image_prompt` to show **left side three-quarter profile view** instead of front-facing. This reduces face recognition while keeping the character identifiable by silhouette, hair, clothing, and build.

```bash
# Update image_prompt to left-side profile
curl -s http://127.0.0.1:8787/entities/<EID> -X PATCH -H 'Content-Type: application/json' \
  -d '{"image_prompt": "<rewritten prompt with left side three-quarter profile view>"}'

# Regenerate with new prompt (after the user agrees to retry)
curl -s http://127.0.0.1:8787/projects/<PID>/reference-images -X POST -H 'Content-Type: application/json' \
  -d '{"entity_ids": ["<EID>"], "force": true, "driver": "click"}'
```

**Prompt rewrite rules for left-side:**
- Replace "front-facing" / "facing camera" with "seen from the left side three-quarter profile"
- Add "Left side three-quarter view, showing silhouette from head to toe"
- Keep ALL clothing, build, hair, and posture descriptions intact
- Remove any age + ethnicity + political role combinations that are too specific

### Round 2: Back view (if left-side still fails)

If left-side profile still triggers UNSAFE_GENERATION, escalate to **full back view**:

```bash
# Update image_prompt to back view
curl -s http://127.0.0.1:8787/entities/<EID> -X PATCH -H 'Content-Type: application/json' \
  -d '{"image_prompt": "<rewritten prompt with back view>"}'

# Regenerate
curl -s http://127.0.0.1:8787/projects/<PID>/reference-images -X POST -H 'Content-Type: application/json' \
  -d '{"entity_ids": ["<EID>"], "force": true, "driver": "click"}'
```

**Prompt rewrite rules for back view:**
- Replace view direction with "seen from behind"
- Add "Back view, showing full silhouette from head to toe"
- Keep clothing, build, hair descriptions
- Remove age/ethnicity if still failing — use only clothing + build + hair

### Round 3: Generic silhouette (last resort)

If back view still fails, strip all identifying details:

```bash
curl -s http://127.0.0.1:8787/entities/<EID> -X PATCH -H 'Content-Type: application/json' \
  -d '{"image_prompt": "Single reference image of an elderly man seen from behind, [hair color] hair, [build] build, [clothing only]. Back view showing full silhouette. Photorealistic studio lighting, neutral grey background."}'
```

Then queue it again as in Round 2.

### Scope: only fix what's broken

Only apply troubleshooting to entities that actually failed with UNSAFE_GENERATION. Do NOT modify entities that generated successfully — their existing ref images are fine.

### Also handle MINOR_INPUT_IMAGE

If `error_code` is `MINOR_INPUT_IMAGE`, the image_prompt describes or implies minors (children). Fix by:
- Remove any mention of children, kids, babies, young people
- Remove "carrying child", "with children", "crying families"
- Replace with adult-only descriptions

Check the queue and verify after each round. Print final results table showing all entities with media_id status.

Print: "All references ready. Run /sw-gen-images <PID> <VID> to generate scene images."
