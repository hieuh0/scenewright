---
name: sw-fix-uuids
description: Check entities, scenes and Flow assets of a project for media_id values that are not Flow UUIDs and repair them from the project's Flow asset list; use after an import or hand edits, or when scenes skip with missing references.
---

Find and fix any non-UUID media_ids across the entities, scenes and Flow assets of a project.

Usage: `/sw-fix-uuids <project_id> <video_id>`

Scenewright reads every media id from Flow's `/edit/<uuid>` link, so generated and uploaded media always get a UUID (`xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx`, lowercase hex). Malformed values can still appear: projects imported from Flow Kit keep their old ids (some are `CAMS...` generation ids, which are not media ids), and `PATCH /entities/<EID>` / `PATCH /scenes/<SID>` accept any string. The repair source is the project's Flow asset list (`GET /projects/<PID>/flow-assets`): each asset records `media_id`, `title`, `role` (`reference`, `scene_image`, `scene_video`, `upload`, `extra`), `character_id`, `scene_id`, `orientation`, `flag` and `local_path`.

UUID check: `^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`. Empty (null) is not an error — it just means "not generated yet".

## Step 1: Load everything

```bash
curl -s http://127.0.0.1:8787/projects/<PID>/flow-assets
curl -s http://127.0.0.1:8787/projects/<PID>/entities
curl -s http://127.0.0.1:8787/videos/<VID>/scenes
```

## Step 2: Check Flow assets

For each asset whose `media_id` is not a UUID, report it. There is no API to change an asset's `media_id` (only `PATCH /flow-assets/<ASSET_ID>` for its `title`), so such an asset cannot be repaired — ignore it as a repair source and tell the user.

## Step 3: Check entities

For each entity whose `media_id` is set but is not a UUID:
- Repair source: the newest asset (latest `created_at`) with `character_id == <EID>`, `role` `reference` or `upload`, and a UUID `media_id`.
- Found → patch it:

```bash
curl -s http://127.0.0.1:8787/entities/<EID> -X PATCH -H 'Content-Type: application/json' \
  -d '{"media_id": "<asset media_id>", "reference_image_url": "<asset local_path>"}'
```

- Not found → the reference does not exist in the linked Flow project (typical after an import). Clear it so `/sw-gen-refs` makes a new one, or upload the local file with `/sw-upload-image --entity <EID>` (its `reference_image_url` is a local path):

```bash
curl -s http://127.0.0.1:8787/entities/<EID> -X PATCH -H 'Content-Type: application/json' -d '{"media_id": null}'
```

Ask the user which of the two before patching.

## Step 4: Check scenes

Read the video's orientation from `GET /videos/<VID>` (`${ori}` = `vertical` or `horizontal`); check the other orientation too if it has media.

For each scene, check these fields:
- `${ori}_image_media_id` — source: newest asset with `scene_id == <SID>`, `role` `scene_image` or `upload`, `orientation == <ORI>`, no flag other than `duplicate_title` (flags are `extra`, `mismatch` and `duplicate_title`)
- `${ori}_video_media_id` — source: newest asset with `scene_id == <SID>`, `role` `scene_video`, `orientation == <ORI>`
- `${ori}_upscale_media_id` — no source: Flow's UI has no upscale, so Scenewright never makes one. Report it; clear it to null only if the user agrees.
- `${ori}_end_scene_media_id` — not used by Scenewright's chain videos (the end frame comes from the next scene's image asset). Report only.

If a field is set but not a UUID:
- Source found → patch the field (and its `_url` with the asset's `local_path`):

```bash
curl -s http://127.0.0.1:8787/scenes/<SID> -X PATCH -H 'Content-Type: application/json' \
  -d '{"<ori>_image_media_id": "<asset media_id>", "<ori>_image_url": "<asset local_path>"}'
```

- No source → the media is not in the linked Flow project. With the user's agreement, reset the slot so the pipelines make it again (`/sw-gen-images` or `/sw-gen-videos`), or upload the local file with `/sw-upload-image --scene <SID>`:

```bash
curl -s http://127.0.0.1:8787/scenes/<SID> -X PATCH -H 'Content-Type: application/json' \
  -d '{"<ori>_image_media_id": null, "<ori>_image_status": "PENDING"}'
```

## Step 5: Output

Print table of all findings:
| Resource | Field | Old value | New value | Source (asset title) |
|----------|-------|-----------|-----------|---------------------|

Mark unrepaired rows and the action suggested. If no fixes needed, print "All media_ids are already UUID format."
