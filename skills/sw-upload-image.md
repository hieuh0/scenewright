---
name: sw-upload-image
description: Upload a local image into the linked Flow project through Flow's upload control and use it as an entity reference image or a scene image; use for brand assets, hand-made refs or replacement scene images.
---

Upload a local image file to Google Flow through the visible upload control and get a media_id (UUID).

Usage: `/sw-upload-image <file_path> [--project <project_id>] [--entity <entity_id> | --scene <scene_id>] [--orientation VERTICAL|HORIZONTAL]`

Useful for: setting channel icons, covers, or any local image as an entity reference or scene image.

Uploads always use the `click` driver (the extension operates Flow's upload button; the body has no `driver` key).

## Step 1: Check the queue and the Flow link

```bash
curl -s http://127.0.0.1:8787/queue
```
Must have `extension_connected: true` and `pause.paused: false`. Abort if not.

```bash
curl -s http://127.0.0.1:8787/projects/<PID>/flow-project
```

The upload is scoped to the project's linked Flow project: `flow_project_id` must be set (`PUT /projects/<PID>/flow-project`, see `/sw-create-project`) and that Flow project must be open in the Chrome tab. Without `--project`, use `GET /active-project`.

## Step 2: Queue the upload

```bash
curl -s http://127.0.0.1:8787/projects/<PID>/uploads -X POST -H 'Content-Type: application/json' -d '{
    "path": "/absolute/path/to/image.png",
    "entity_id": "<EID>"
  }'
```

**Parameters:**
- `path` (required): Absolute path to a local image file (PNG, JPEG, WebP; the format is read from the file, not the extension). A missing or unreadable file answers 400.
- `entity_id` or `scene_id` (optional, not both): where the result goes. The entity must be linked to the project; the scene must belong to one of its videos.
- `orientation` (optional): defaults from the image itself — taller than wide = `VERTICAL`, otherwise `HORIZONTAL`. For a scene image, pass the video's orientation.

**Response (HTTP 202):** the queued job (`id`, `driver: "click"`, `status`). The extension runs it in the Flow tab after a random 20-45 s gap. Check it every 30-60 s — no polling scripts or loops:

```bash
curl -s http://127.0.0.1:8787/jobs/<JOB_ID>
```

When done, the job has `media_id` (the UUID from Flow's `/edit/<uuid>` link), `flow_title` and `output_path` (the path you sent: an upload by `path` is not copied; only a raw image body sent to `POST /projects/<PID>/uploads/file` is saved under `<project>/uploads/`). That `media_id` is the id used everywhere (entity refs, scene images, video start frames).

If the queue pauses (unusual-activity warning, captcha, extension warning), stop: the user checks the Flow tab and resumes (`scenewright queue resume` or `POST /queue/resume` with `{"confirm": true}`). Never resume automatically, never solve captchas.

## Step 3: Apply the media_id

### Option A: Set as entity reference image

Pass `entity_id` in Step 2. On success the entity's `media_id` and `reference_image_url` (that same path) are set automatically, and the upload is the entity's reference from then on (newest reference wins, matched by its Flow title).

### Option B: Set as scene image

Pass `scene_id` (and `orientation`) in Step 2. The scene's `${ori}_image_status` goes to PROCESSING, then COMPLETED with `${ori}_image_media_id` and `${ori}_image_url` set. The upload becomes the scene's newest image, so videos and CONTINUATION edits start from it.

### Option C: Create new entity with uploaded image

```bash
# 1. Create the entity in the project
curl -s http://127.0.0.1:8787/projects/<PID>/entities -X POST -H 'Content-Type: application/json' -d '{
    "name": "Asset Name",
    "entity_type": "visual_asset",
    "description": "What the image shows"
  }'

# 2. Upload the file into it (Step 2 with "entity_id": "<new EID>")
```

An upload without `entity_id` or `scene_id` is still recorded as a Flow asset of the project (`GET /projects/<PID>/flow-assets`) but nothing points at it.

## Step 4: Verify

```bash
# For entity:
curl -s http://127.0.0.1:8787/entities/<EID>

# For scene:
curl -s http://127.0.0.1:8787/scenes/<SID>

# Titles and flags
curl -s http://127.0.0.1:8787/projects/<PID>/flow-assets
```

If the new reference is flagged `duplicate_title`, ask the user to rename it in Flow and record the title with `PATCH /flow-assets/<ASSET_ID>` `{"title": "..."}`. A failed job carries an `error_code` — send the user to `/sw-doctor`; retrying (`POST /jobs/<JOB_ID>/retry`) is their decision.

## Common Workflows

### Upload channel branding assets
```bash
# Upload icon
/sw-upload-image youtube/channels/<channel>/<channel>_icon.png --project <PID>
# Upload cover
/sw-upload-image youtube/channels/<channel>/<channel>_cover.png --project <PID>
```
(Expand to absolute paths before calling the API.)

### Replace a scene image with a local file
```bash
/sw-upload-image /path/to/better_image.png --project <PID> --scene <SID> --orientation <ORI>
# Then regenerate the video from the new image (/sw-gen-videos with force)
```

## Notes

- The upload goes through the Scenewright extension operating Flow's own upload control in the visible tab — never a hidden Flow endpoint
- Supported formats: PNG, JPEG, WebP (detected from the file contents)
- The uploaded image becomes a Flow asset usable for video generation, edits, or as a reference image
- If the job fails or no `media_id` appears, check the Flow tab and run `/sw-doctor`
