# Scenewright HTTP API — Reference

**English** · [Tiếng Việt](api-reference.vi.md)


This document describes every HTTP route the Scenewright server (`apps/server`)
registers: its purpose, the request (path, query, body), the response and common
errors. It is written for users, for the skills in `skills/`, and for AI agents
that call the API.

> **Source of truth.** Request/response schemas live in `packages/shared/src/`
> (zod) and routes live in `apps/server/src/routes/`. When this document and the
> code disagree, **the code is right**. The documentation is split in two: this file (CRUD, Flow, pipelines, queue) and
> [api-reference-post-production.md](api-reference-post-production.md) (post-production,
> review, publishing, dashboard, WebSocket, error codes). The route list is registered in
> [`apps/server/src/routes/index.ts`](../apps/server/src/routes/index.ts).

## Contents

1. [Conventions](#1-conventions)
2. [Health](#2-health)
3. [Projects](#3-projects)
4. [Entities (characters, locations, props)](#4-entities)
5. [Videos](#5-videos)
6. [Scenes](#6-scenes)
7. [Active project, materials, models](#7-active-project-materials-models)
8. [Flow project and Flow assets](#8-flow-project-and-flow-assets)
9. [Image/video generation pipelines (queued, HTTP 202)](#9-generation-pipelines)
10. [Queue, jobs and batches](#10-queue-jobs-and-batches)
11. [Self-check and extension pairing](#11-self-check-and-extension-pairing)
12. [Post-production: overlays, subtitles, film, TTS](api-reference-post-production.md#12-post-production) — part 2
13. [AI video review](api-reference-post-production.md#13-video-review) — part 2
14. [Publishing: thumbnails, branding, SEO](api-reference-post-production.md#14-publishing) — part 2
15. [Dashboard routes](api-reference-post-production.md#15-dashboard-routes) — part 2
16. [Extension WebSocket](api-reference-post-production.md#16-extension-websocket) — part 2
17. [Job error codes](api-reference-post-production.md#17-job-error-codes) — part 2

---

## 1. Conventions

| Item | Value |
|---|---|
| Base URL | `http://127.0.0.1:8787` (change the port with `SCENEWRIGHT_PORT`) |
| Format | JSON in, JSON out. Send `Content-Type: application/json` when there is a body |
| Authentication | No token. The server listens only on loopback `127.0.0.1` |
| Ids | Opaque strings (1–128 characters). Flow media ids / Flow project ids are UUIDs of the form `xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx` |
| Timestamps | ISO-8601 strings (`created_at`, `updated_at`, ...) |
| Strict bodies | Most bodies use `strictObject`: **unknown fields are rejected** with 400 |

### 1.1 Access protection

- **Host guard** ([`http/host-guard.ts`](../apps/server/src/http/host-guard.ts)): the
  `Host` header must be `127.0.0.1:<port>`, `localhost:<port>` or `[::1]:<port>`. Anything else
  → `421 Misdirected request` (protects against DNS rebinding).
- **Same-origin for writes** ([`dashboard/cors.ts`](../apps/server/src/dashboard/cors.ts)):
  browser requests (with an `Origin` header) using a method other than `GET/HEAD/OPTIONS` from
  a foreign origin → `403`. curl and the CLI send no `Origin`, so they are unaffected.
  `SCENEWRIGHT_DASHBOARD_DEV=1` allows the Vite dev server (`:5173`);
  `SCENEWRIGHT_DASHBOARD_ORIGINS` adds custom origins (comma-separated).

### 1.2 Error format

Every error returns:

```json
{ "error": "Invalid request", "details": [{ "path": "name", "message": "Too small: expected string to have >=1 characters" }] }
```

| Code | Meaning |
|---|---|
| 400 | Input does not match the schema (`details` lists each error), or referenced data is invalid |
| 403 | Cross-origin write, or not the paired extension |
| 404 | `"<Resource> not found"` |
| 409 | State conflict (job cannot be cancelled, SQLite constraint violation, missing clips...) |
| 421 | `Host` is not loopback |
| 422 | The Flow UI lacks the feature (`details.code = "UNSUPPORTED"`) |
| 500 | Internal error (message hidden), or ffmpeg failure (message kept) |
| 502 | An external CLI/TTS failed |
| 503 | An external tool is missing (ffmpeg, Python TTS, AI CLI) |
| 504 | An external tool timed out |

### 1.3 Media generation principles

The server **never** calls Google Flow directly. Pipeline routes only **queue
jobs** (HTTP 202); the Chrome extension carries out each job in the open Flow tab,
like a real user. Track progress with `GET /queue`,
`GET /jobs?project_id=...` and the `*_status` fields of scenes/entities. See
[project-workflow.md](project-workflow.md) for the full flow.

Downloaded media is saved as local files in
`$SCENEWRIGHT_OUTPUT_DIR` (default `~/.scenewright/output/<project-slug>_<id8>/`).
The `*_url` fields of scenes/entities hold **local file paths**, which never expire.

---

## 2. Health

### `GET /health`

Checks that the server is alive and the database is usable.

```json
200 { "status": "ok", "service": "scenewright-server" }
```

---

## 3. Projects

Schema: [`packages/shared/src/project.ts`](../packages/shared/src/project.ts).

### The `Project` object

| Field | Type | Notes |
|---|---|---|
| `id` | string | |
| `name` | string | |
| `description`, `story` | string \| null | |
| `thumbnail_url` | string \| null | |
| `language` | string | default `en` |
| `status` | `ACTIVE` \| `ARCHIVED` \| `DELETED` | |
| `user_paygate_tier` | `PAYGATE_TIER_ONE` \| `PAYGATE_TIER_TWO` | |
| `narrator_voice`, `narrator_ref_audio` | string \| null | default voice used when narrating |
| `material` | string | material id (visual style), default `realistic` |
| `allow_music` | boolean | when `true`, video prompts keep background music |
| `allow_voice` | boolean | when `true`, video prompts keep character dialogue |
| `video_model_family` | `veo` \| `omni_flash` | |
| `created_at`, `updated_at` | string | |

### `GET /projects?status=ACTIVE`

Lists projects; `status` is optional. → `200 Project[]`.

### `POST /projects`

Creates a project, optionally with entities (created and linked in the same transaction).

```json
{
  "name": "Battle of Bạch Đằng 938",
  "story": "Ngô Quyền plants stakes in the Bạch Đằng River...",
  "description": "Short documentary",
  "language": "vi",
  "material": "realistic",
  "allow_music": false,
  "allow_voice": true,
  "video_model_family": "veo",
  "entities": [
    { "name": "Ngô Quyền", "entity_type": "character", "description": "General, 40 years old, leather armor", "flow_voice": "Fenrir" },
    { "name": "Bạch Đằng River", "entity_type": "location" }
  ]
}
```

| Field | Required | Default | Constraints |
|---|---|---|---|
| `name` | ✔ | | 1–200 characters |
| `description`, `story` | | | ≤ 20 000 characters |
| `language` | | `en` | 2–16 characters |
| `user_paygate_tier` | | `PAYGATE_TIER_ONE` | |
| `material` | | `realistic` | must exist |
| `allow_music`, `allow_voice` | | `false` | |
| `video_model_family` | | `veo` | |
| `entities[]` | | | ≤ 200, each element follows [EntityCreate](#post-projectsidentities) |

→ `201 { ...Project, "entities": Entity[] }`

### `GET /projects/:id` → `200 Project` | `404`

### `PATCH /projects/:id`

Body: every `Project` field except `id`/timestamps, all optional (`description`,
`story`, `thumbnail_url`, `narrator_voice`, `narrator_ref_audio` accept `null`).
A new `material` must exist. → `200 Project`.

### `DELETE /projects/:id`

Deletes the project with cascade (videos, scenes, jobs...). The queue drops a running
job if it is deleted. → `200 { "ok": true }`.

---

## 4. Entities

An entity is a reference subject (character, location, prop...). Its reference image
is attached to every scene generation so the subject looks the same across scenes.
Schema: [`packages/shared/src/entity.ts`](../packages/shared/src/entity.ts).

### The `Entity` object

| Field | Type | Notes |
|---|---|---|
| `id`, `name`, `slug` | string | |
| `entity_type` | `character` \| `location` \| `creature` \| `visual_asset` \| `generic_troop` \| `faction` | |
| `description`, `image_prompt` | string \| null | `image_prompt` is built by the server from the description + material |
| `voice_description` | string \| null | ~30 words |
| `reference_image_url` | string \| null | local path of the reference image file |
| `media_id` | string \| null | Flow media UUID of the reference image |
| `personality` | string \| null | personality for the Flow character (≤ 1000) |
| `flow_voice` | enum \| null | one of 30 Gemini voices, e.g. `Achernar`, `Fenrir`, `Kore`, `Puck`; list and preview them with [Flow voices](#flow-voices) |
| `voice_style` | string \| null | how the voice performs (≤ 500) |

### `GET /projects/:id/entities` → `200 Entity[]`

### `POST /projects/:id/entities`

```json
{
  "name": "Ngô Quyền",
  "entity_type": "character",
  "description": "General, 40 years old, brown leather armor, short beard",
  "voice_description": "Deep, firm, unhurried voice",
  "personality": "Calm, decisive",
  "flow_voice": "Fenrir",
  "voice_style": "Speaks slowly, with authority"
}
```

`name` is required; `entity_type` defaults to `character`. → `201 Entity`.

### `PUT /projects/:id/entities/:entityId`

Links an existing entity to the project. → `200 { "ok": true }`.

### `DELETE /projects/:id/entities/:entityId`

Unlinks it (does not delete the entity). → `200 { "ok": true }` | `404`.

### `GET /entities/:id` → `200 Entity`

### `PATCH /entities/:id`

Body: `name`, `entity_type`, `description`, `image_prompt`, `voice_description`,
`reference_image_url`, `media_id`, `personality`, `flow_voice`, `voice_style`
(all optional, most accept `null`). → `200 Entity`.

### `DELETE /entities/:id` → `200 { "ok": true }`

---

## 5. Videos

A project has many videos (episodes). Schema:
[`packages/shared/src/video.ts`](../packages/shared/src/video.ts).

### The `Video` object

`id`, `project_id`, `title`, `description`, `display_order`, `status`
(`DRAFT|PROCESSING|COMPLETED|FAILED`), `orientation` (`VERTICAL|HORIZONTAL|null`),
`vertical_url`, `horizontal_url`, `thumbnail_url`, `duration`,
`target_duration_s`, `resolution`, `privacy` (`public|unlisted|private`), `tags`,
`created_at`, `updated_at`.

### `GET /projects/:id/videos` → `200 Video[]`

### `POST /projects/:id/videos`

```json
{ "title": "Episode 1 — Wooden stakes", "description": "...", "orientation": "VERTICAL", "target_duration_s": 60 }
```

`title` is required; `display_order` defaults to the end of the list. → `201 Video`.

### `GET /videos/:id` · `PATCH /videos/:id` · `DELETE /videos/:id`

PATCH accepts every editable `Video` field. DELETE → `{ "ok": true }`.

---

## 6. Scenes

A scene is one shot in a video. Each scene tracks **two parallel orientations**
(vertical/horizontal), each with 3 media slots (image, video, upscale) made of `*_url`,
`*_media_id`, `*_status`. Schema:
[`packages/shared/src/scene.ts`](../packages/shared/src/scene.ts).

### The `Scene` object (abridged)

| Field | Notes |
|---|---|
| `id`, `video_id`, `display_order` | |
| `prompt` | scene description (required on create) |
| `image_prompt`, `video_prompt` | dedicated image / video prompts; `prompt` is used when `null` |
| `transition_prompt` | motion from this scene to the next (used with `chain`) |
| `narrator_text` | narration text for TTS |
| `character_names` | names/slugs of the entities that appear in the scene |
| `chain_type` | `ROOT` (starts a chain), `CONTINUATION` (the image is an edit of the parent scene's image), `INSERT` (inserted in between) |
| `parent_scene_id` | parent scene of a `CONTINUATION` |
| `source` | `root` \| `user` \| `system` |
| `{vertical,horizontal}_{image,video,upscale}_{url,media_id,status}` | `status` ∈ `PENDING|PROCESSING|COMPLETED|FAILED` |
| `{vertical,horizontal}_end_scene_media_id` | last frame when chaining |
| `trim_start`, `trim_end`, `duration` | seconds |

### `GET /videos/:id/scenes` → `200 Scene[]` (ordered by `display_order`)

### `POST /videos/:id/scenes`

```json
{
  "prompt": "Ngô Quyền stands on a rocky outcrop looking down at the river at dawn",
  "image_prompt": "Wide shot, general on a rock above a misty river at dawn",
  "video_prompt": "Slow push-in, wind moves his cloak, river mist drifts",
  "narrator_text": "In 938, on the Bạch Đằng River...",
  "character_names": ["Ngô Quyền", "Bạch Đằng River"],
  "chain_type": "ROOT"
}
```

| Field | Default | Notes |
|---|---|---|
| `prompt` | — | required |
| `display_order` | end of the video | with `INSERT`, later scenes are shifted down |
| `chain_type` | `ROOT` | |
| `source` | `root` | |
| `character_names` | | ≤ 50 elements |

→ `201 Scene`.

### `DELETE /videos/:id/scenes?source=system`

Bulk-deletes scenes by source (`system` by default, or `user`) and then renumbers.
→ `200 { "deleted": 3, "remaining": 12 }`.

### `GET /scenes/:id` · `PATCH /scenes/:id` · `DELETE /scenes/:id`

PATCH accepts prompts, chain fields, every media slot, `trim_*`, `duration`, `narrator_text`.
DELETE → `{ "ok": true }`.

---

## 7. Active project, materials, models

### `GET /active-project`

```json
200 {
  "project_id": "p_123", "project_name": "Battle of Bạch Đằng 938", "video_id": "v_1",
  "orientation": "VERTICAL", "material": "realistic", "status": "ACTIVE",
  "source": "explicit"
}
```

`source`: `explicit` (set by the user), `fallback_most_recent` (the newest project),
`none` (no project yet).

### `PUT /active-project` — body `{ "project_id": "p_123" }` → `200 ActiveProject`
### `DELETE /active-project` → `200 { "ok": true }`

### Materials (visual styles)

Schema: [`packages/shared/src/material.ts`](../packages/shared/src/material.ts).
There are 13 built-in materials; at most 50 custom materials.

| Route | Description |
|---|---|
| `GET /materials` | List of `Material[]` |
| `GET /materials/:id` | One material |
| `POST /materials` | Create a custom one → `201` |
| `DELETE /materials/:id` | `400` if built-in, `409` if a project uses it |

```json
POST /materials
{
  "id": "ink_wash",
  "name": "Ink wash",
  "style_instruction": "Traditional East Asian ink wash painting, soft gradients",
  "environment_style_instruction": "Ink wash landscape, misty mountains",
  "negative_prompt": "photo, 3d render",
  "scene_prefix": "Ink wash painting.",
  "lighting": "Soft diffuse light"
}
```

`id`: lowercase slug `^[a-z][a-z0-9_]{1,63}$`; `style_instruction` 10–2000 characters.
The response also includes `is_builtin`.

### Models

| Route | Description |
|---|---|
| `GET /models` | Catalog of Flow models by UI label |
| `PATCH /models` | Change the default models |

```json
GET /models → 200
{
  "image_models": [
    { "id": "NANO_BANANA_PRO", "kind": "image", "ui_label": "Nano Banana Pro", "family": null, "verified_in_ui": true },
    { "id": "NANO_BANANA_2_1", "kind": "image", "ui_label": "Nano Banana 2.1", "family": null, "verified_in_ui": true },
    { "id": "NANO_BANANA_2_LITE", "kind": "image", "ui_label": "Nano Banana 2 Lite", "family": null, "verified_in_ui": true }
  ],
  "video_models": [
    { "id": "VEO_3_1_LITE", "kind": "video", "ui_label": "Veo 3.1 - Lite", "family": "veo", "verified_in_ui": true },
    { "id": "OMNI_1_2_FLASH", "kind": "video", "ui_label": "Omni 1.2 Flash", "family": "omni_flash", "verified_in_ui": true }
  ],
  "default_image_model": "NANO_BANANA_PRO",
  "default_video_model": "VEO_3_1_LITE"
}

PATCH /models
{ "default_image_model": "NANO_BANANA_2_1", "default_video_model": "OMNI_1_2_FLASH" }
```

An id not in the catalog → `400`. The catalog lives in
[`services/model-catalog.ts`](../apps/server/src/services/model-catalog.ts).
On every pipeline route, `model_label` accepts **an id or a UI label**.

---

## 8. Flow project and Flow assets

Each Scenewright project is linked to **one** project at
`https://flow.google.com/project/<uuid>`.

### `GET /projects/:id/flow-project`

```json
200 { "flow_project_id": "1b2c...", "url": "https://flow.google.com/project/1b2c..." }
```

When not linked yet → both fields are `null`.

### `PUT /projects/:id/flow-project`

Links to a Flow project created by hand. Body
`{ "flow_project_id": "<uuid>" }` (must be a valid UUID). → `200` as above.

### `POST /projects/:id/flow-project`

Queues a `flow_project` job: the extension clicks "New project" on the Flow home page,
names it and reports the id back so it is linked automatically.

```json
{ "title": "Bach Dang 938" }   // optional, defaults to the project name
```

→ `202 QueueJob`. `409` if the project is already linked, or a project-creation job is
already running (so a duplicate Flow project is never created).

### `GET /projects/:id/flow-assets`

Every Flow asset the project knows about:

```json
200 [{
  "id": "fa_1", "project_id": "p_123", "media_id": "8f0e...", "title": "Ngô Quyền",
  "kind": "image", "role": "reference", "character_id": "e_1", "scene_id": null,
  "orientation": "VERTICAL", "job_id": "j_9", "local_path": "/Users/.../ngo-quyen.png",
  "width": 768, "height": 1376, "flag": null, "created_at": "..."
}]
```

`role`: `reference | scene_image | scene_video | upload | extra`.
`flag`: `extra | mismatch | duplicate_title | null`.

### `PATCH /flow-assets/:id`

Use after renaming an asset in Flow (reference image titles must be **unique** because
the extension attaches by title). Body `{ "title": "Ngô Quyền v2" }` → `200 FlowAsset`.

---

## 9. Generation pipelines

Code: [`apps/server/src/pipelines/`](../apps/server/src/pipelines/). Every route here
only **queues jobs** and returns immediately.

**Common response** (unless stated otherwise):

```json
202 {
  "queued":  [ QueueJob, ... ],
  "skipped": [ { "id": "<scene or entity id>", "reason": "scene already has an image (use force to regenerate)" } ]
}
```

**Driver** (`driver`):

- `agent` (default for images): bundles up to `batch_size` (≤ 10) images into **one
  Flow Agent message**.
- `click`: the extension fills the composer and actually clicks Generate for each job. Videos,
  `CONTINUATION` image edits, uploads and Flow characters **always** use `click`.

### `POST /projects/:id/reference-images`

Generates reference images for entities. `location` gets a landscape frame, everything else portrait.

```json
{ "driver": "agent", "entity_ids": ["e_1", "e_2"], "force": false, "model_label": "Nano Banana Pro" }
```

| Field | Default | Notes |
|---|---|---|
| `driver` | `agent` | |
| `entity_ids` | every entity in the project | ids not in the project → `400` |
| `force` | `false` | regenerate even if an image exists |
| `model_label` | default image model | id or UI label |

Common skip reasons: `entity has no image_prompt`, `entity has a Flow
character; it needs no reference image`, `a reference image is already queued`,
`entity already has a reference image (use force to regenerate)`.

### `POST /videos/:id/scene-images`

```json
{ "orientation": "VERTICAL", "driver": "agent", "scene_ids": ["s_1"], "force": false, "model_label": "NANO_BANANA_PRO" }
```

`orientation` is required. `ROOT`/`INSERT` scenes are generated with the reference images of
the entities in `character_names`; `CONTINUATION` scenes become `click` jobs that edit
the parent scene's image (skipped with reason `parent scene image is not in Flow yet` if the parent
has no image yet). When an entity already has a Flow character, the `click` driver attaches the character
(appearance + voice) instead of the reference image.

### `POST /videos/:id/scene-videos`

```json
{
  "orientation": "VERTICAL",
  "duration_s": 8,
  "mode": "first_frame",
  "resolution": "720p",
  "model_label": "Veo 3.1 - Lite",
  "scene_ids": ["s_1", "s_2"],
  "force": false,
  "chain": false
}
```

| Field | Default | Notes |
|---|---|---|
| `orientation` | — | required |
| `duration_s` | — | required. **Veo 3.1 - Lite: 8 only**; **Omni 1.2 Flash: 3–15**. Invalid → `400` |
| `mode` | `first_frame` | `first_frame` (scene image as first frame, `i2v` job), `first_last` (first frame + next scene's image as last frame), `reference` (Omni, up to 7 reference images, `r2v` job), `text` (prompt only, `t2v` job) |
| `resolution` | `720p` | or `360p` |
| `chain` | `false` | each scene runs from its own image to the next scene's image using `transition_prompt` |

The prompt is taken in the order `video_prompt` → `prompt` (`first_last` prefers
`transition_prompt`). Characters mentioned in the prompt as `@<name>` are typed
as Flow mentions. Skip reasons: `scene image is not in Flow yet`,
`next scene image is not in Flow yet`, `a video is already queued`,
`scene has no video prompt`, duplicate Flow titles...

### `POST /videos/:id/upscale`

Always `422`: the Flow UI has no video upscale button.

```json
{ "error": "Unsupported: Flow has no video upscale control in its UI; upscaling is not supported.", "details": { "code": "UNSUPPORTED", "feature": "video_upscale" } }
```

### `POST /projects/:id/flow-characters`

Creates a **Flow character** (name, personality, voice) on Flow's character page. Its picture
comes from, in this order:

1. `portrait_path`: your own picture, uploaded with the page's **Upload** (no prompt needed);
2. the entity's reference image already in Flow (**Add from project**);
3. the entity's `image_prompt`, drawn by Flow ("Describe your character…").

```json
{ "entity_ids": ["e_1"], "views": ["portrait", "body"] }
{ "entity_ids": ["e_1"], "portrait_path": "/Users/me/refs/lan-face.png", "body_path": "/Users/me/refs/lan-body.png" }
```

- `entity_ids` default: every `character` and `creature`.
- `views`: extra images Flow draws on the character page before saving (each kind at most once).
- `portrait_path`, `body_path`: absolute paths of PNG, JPEG or WebP files on the server's machine
  (`POST /projects/:id/files` keeps one sent from a browser and answers its path). They need exactly
  one entity in `entity_ids`. `body_path` is uploaded into the **Body** slot ("Create body", then
  Upload) instead of drawing one, so it cannot be combined with the `body` view. `400` if a file is
  not a supported image.
- Entities that already have a Flow character are skipped (discard it first). Character jobs
  never retry automatically.

### `GET /projects/:id/flow-characters`

```json
200 [{ "project_id": "p_123", "character_id": "e_1", "flow_character_id": "3a9d...", "name": "Ngô Quyền", "voice": "Fenrir", "job_id": "j_7", "created_at": "...", "updated_at": "..." }]
```

### `POST /projects/:id/flow-characters/discard`

Moves a Flow character to the Flow trash (recoverable) and forgets it.

```json
{ "flow_character_id": "3a9d...-uuid", "name": "Ngô Quyền" }
```

→ `202 QueueJob`.

### Flow voices

The voices a Flow character can speak with, to pick one that suits a character
(`flow_voice`) and listen to it first. The extension reads them from the **Voices**
tab of the composer's picker; nothing is saved in Flow and no credits are spent.

#### `GET /flow-voices`

```json
200 {
  "source": "flow",
  "read_at": "2026-12-10T07:02:11.000Z",
  "voices": [
    { "name": "Kore", "gender": "female", "description": "Female, firm, mid pitch",
      "sample_url": "https://www.gstatic.com/aitestkitchen/voices/samples/Kore.wav" }
  ]
}
```

- `source`: `flow` once the extension has read the list (`read_at` says when), otherwise
  `builtin`: the 30 voices as Flow listed them on 10/12/2026.
- `gender`: `female`, `male`, `ungendered` or `null`, taken from the head of `description`.
- `sample_url`: Flow's stock sample of the voice (what its Preview plays with no line), public.

#### `POST /projects/:id/flow-voices/refresh`

Queues a `voice` job that reads the list again from Flow (`click`). An open voice job is
reused. `409` if the project has no Flow project. → `202 QueueJob`.

#### `POST /projects/:id/flow-voices/preview`

Has Flow speak a line in a voice (Flow's "Play preview"), e.g. the character's own line in
Vietnamese. The job also refreshes the list.

```json
{ "voice": "Kore", "text": "Xin chào, tôi là Lan.", "style": "Nói chậm, ấm áp" }
```

| Field | Required | Notes |
|---|---|---|
| `voice` | ✓ | a name from `GET /flow-voices` (case ignored) |
| `text` | ✓ | ≤ 120 characters (Flow's "Sample dialogue") |
| `style` | | ≤ 500; Flow's "Customize performance", the same as an entity's `voice_style` |

```json
202 { "status": "queued", "voice": "Kore", "key": "3f1c…", "url": "/flow-voices/previews/3f1c…", "job": { "id": "j_9", "kind": "voice", … } }
200 { "status": "ready",  "voice": "Kore", "key": "3f1c…", "url": "/flow-voices/previews/3f1c…" }
```

Previews are cached by voice, line and style under `~/.scenewright/voice-previews/`: the
same request answers `200` at once. While the job runs, the same request returns the same
job. Wait for it with `GET /jobs/<id>`, then play `url`. `400` for an unknown voice or a
line over 120 characters, `409` without a Flow project.

#### `GET /flow-voices/previews/:key`

Streams a preview (`audio/wav`, `Range` supported). `404` until its job has finished.

### `POST /projects/:id/uploads`

Uploads a local image into the Flow project (always `click`).

```json
{ "path": "/Users/me/refs/ngo-quyen.png", "entity_id": "e_1", "orientation": "VERTICAL" }
```

| Field | Required | Notes |
|---|---|---|
| `path` | ✓ | absolute path of a PNG, JPEG or WebP file on the server's machine |
| `entity_id` | | the image becomes the entity's reference image |
| `scene_id` | | the image becomes the scene's image (the first frame of its `first_frame` video) |
| `orientation` | | `VERTICAL` / `HORIZONTAL`; default from the image's width and height |

Flow asks to confirm the rights to an uploaded file ("Rights to use this image"); the extension
confirms it for you, so upload only images you have the rights to use. This applies to the
character pictures of `POST /projects/:id/flow-characters` too.

Only one of `entity_id`/`scene_id`. To make a Flow character from your own pictures, use
`portrait_path` / `body_path` of [`POST /projects/:id/flow-characters`](#post-projectsidflow-characters).
→ `202 QueueJob`.

### `POST /projects/:id/uploads/file`

The same upload, with the image sent as the raw request body instead of a path (the dashboard's
**Upload image** and **Upload scene image** buttons use it).
`Content-Type` must be `image/png`, `image/jpeg` or `image/webp`; at most 30 MB. The other fields
go in the query string:

```bash
curl -X POST "http://127.0.0.1:8787/projects/p_123/uploads/file?entity_id=e_1&file_name=ngo-quyen.png" \
  -H "Content-Type: image/png" --data-binary @ngo-quyen.png
```

Query: `entity_id`, `scene_id`, `orientation`, `file_name`. The server keeps the file at
`<output>/<project>/uploads/<name>-<id>.<ext>` and queues the same job as `POST /projects/:id/uploads`.
`400` if the body is not a PNG, JPEG or WebP image, `415` for another `Content-Type`.
→ `202 QueueJob`.

### `POST /projects/:id/files`

Keeps an image sent as the raw request body (same types and limit as above) for a later request,
without queueing anything: the dashboard's **Create character from images** sends the portrait and
body picture here, then passes the answered paths to `POST /projects/:id/flow-characters`.
Query: `file_name`.

```json
201 { "path": "/Users/me/.scenewright/output/bach_dang_1a2b3c4d/uploads/lan-face-5e6f7a8b.png", "file_name": "lan-face-5e6f7a8b.png" }
```

### `POST /projects/:id/thumbnail-jobs`

Queues a thumbnail image job.

```json
{ "prompt": "Epic battle on a river at dawn, wooden stakes", "character_names": ["Ngô Quyền"], "orientation": "HORIZONTAL", "driver": "agent", "variant": 1 }
```

→ **`201 QueueJob`**; `409` if a named character has no usable Flow reference yet.

---

## 10. Queue, jobs and batches

Schema: [`packages/shared/src/flow-job.ts`](../packages/shared/src/flow-job.ts);
coordination: [`queue/coordinator.ts`](../apps/server/src/queue/coordinator.ts).

### `GET /queue`

```json
200 {
  "pause": { "paused": false, "reason": null, "detail": null, "job_id": null, "batch_id": null, "at": null },
  "config": { "min_delay_s": 20, "max_delay_s": 45, "max_in_flight": 4, "...": "..." },
  "extension_connected": true,
  "active": { "kind": "job", "id": "j_42", "reconcile": false },
  "next_dispatch_at": "2026-12-10T03:15:22.000Z",
  "in_flight": [ { "job_id": "j_40", "submitted_at": "2026-12-10T03:14:01.000Z", "percent": 63 } ],
  "counts": { "QUEUED": 5, "RUNNING": 1, "SUCCEEDED": 12 }
}
```

- `pause.reason`: `user`, `unusual_activity`, `captcha`, `extension_warning`, `agent_error`.
- `active.kind`: `job` (one click job), `batch` (one Flow Agent batch), `collect`
  (a sweep of the results grid).
- `in_flight`: click jobs that have been submitted and are rendering in Flow.

### `POST /queue/pause`

Body `{ "detail": "lunch break" }` (optional). No new work is taken; work already in
Flow still completes. → `200 { "pause": QueuePause }`.

### `POST /queue/resume`

Body **required** `{ "confirm": true }` — only a human may resume, especially after
a Flow warning. → `200 { "pause": QueuePause }`.

### `GET /queue/config` · `PATCH /queue/config`

| Field | Default | Constraints | Meaning |
|---|---|---|---|
| `min_delay_s` / `max_delay_s` | 20 / 45 | 0–3600, min ≤ max | random pause between two submits |
| `max_credits_per_job` | 50 | ≥ 0 | credit ceiling for one generation, checked before every submit |
| `max_credits_per_batch` | 500 | ≥ 0 | ceiling for one Agent batch and for the total of jobs rendering |
| `credit_cost_estimates` | `{}` | `{ "<model label>": number }` | estimated cost when Flow shows no price; **an unknown price blocks the submit** |
| `batch_size` | 10 | 1–10 | |
| `verification` | `text` | `text`, `text+vision`, `off` | how Agent batch results are checked |
| `agent_timeout_s` / `job_timeout_s` | 600 / 600 | 30–3600 | |
| `max_in_flight` | 4 | 1–4 | number of `image/i2v/r2v/t2v` click jobs rendering at once; `1` = hold the tab from click to download |
| `lease_ttl_s` | 300 | 30–3600 | |
| `ui_language` | `en` | | Flow UI language |
| `download_roots` | `[~/Downloads]` | ≤ 10 absolute paths | directories the extension may report downloaded files from |

```json
PATCH /queue/config
{ "credit_cost_estimates": { "Nano Banana Pro": 0, "Veo 3.1 - Lite": 10 }, "max_in_flight": 2 }
```

→ `200 QueueConfig`.

### `GET /jobs?status=&project_id=&limit=`

`limit` 1–500, default 100. → `200 QueueJob[]`.

### The `QueueJob` object

| Field | Notes |
|---|---|
| `id`, `provider` (`flow`) | |
| `kind` | `image`, `edit_image`, `i2v`, `r2v`, `t2v`, `upscale`, `upload`, `character`, `flow_project`, `voice` |
| `driver` | `agent` \| `click` |
| `status` | `QUEUED` → `CLAIMED` → `RUNNING` → `SUCCEEDED` \| `FAILED` \| `CANCELLED` |
| `prompt`, `orientation` | |
| `extra` | target (`target`), `model_label`, `ingredients`, `video` config... |
| `progress`, `progress_message` | |
| `project_id`, `request_id`, `batch_id`, `retry_of` | |
| `submit_intent_at` | when the intent to submit was recorded (before the real click) |
| `media_id`, `flow_title`, `output_path` | result in Flow and the local file |
| `error_code`, `error_message` | see the [error code table](api-reference-post-production.md#17-job-error-codes) |

### `GET /jobs/:id` → `200 QueueJob`

### `POST /jobs/:id/cancel`

Cancels a Flow job that has not been claimed yet, or stops waiting for a rendering job (the result stays in Flow).
→ `200 QueueJob`; `409` if the job is already finished or is being reconciled.

### `POST /jobs/:id/retry`

A human decides to rerun a `FAILED`/`CANCELLED` job (the queue **never retries on its own**).
Body `{ "driver": "click" }` (default) or `"agent"` for image jobs.
→ `201 QueueJob` (a new copy, with `retry_of` pointing at the old job). `flow_project` jobs
cannot be retried (`409`).

### `POST /jobs/:id/reconcile`

For a job that failed **after reaching Flow** (it has `submit_intent_at`): looks for the result
in Flow and downloads it instead of generating again. → `202 QueueJob`; `409` if the job belongs to a batch
(use the batch route) or was never submitted.

### `GET /jobs/:id/upload-file`

The extension downloads the file of the running upload job (binary stream). `409` if the job is not running.

### `GET /batches` · `GET /batches/:id`

Flow Agent batches; `GET /batches/:id` returns `{ ...batch, "jobs": QueueJob[] }`.

### `POST /batches/:id/reconcile`

For a batch whose message was already sent to Flow: reopens the failed jobs and reconciles them with Flow, **without resending**.
→ `202 { ...batch, "jobs": [...], "reopened_jobs": <number> }`.

### Equivalent CLI

```bash
scenewright queue status
scenewright queue pause "reason"
scenewright queue resume
```

---

## 11. Self-check and extension pairing

Code: [`routes/selfcheck.ts`](../apps/server/src/routes/selfcheck.ts).

### `POST /selfcheck`

Asks the extension to check the controls on the Flow tab **by reading the DOM only** (no clicks).

```json
{ "project_id": "p_123", "open": ["Settings", "key:Escape"] }
```

`project_id` defaults to the active project. `open` (≤ 8 steps) is a "survey": clicks that open
tabs/panels before reading; steps of the form `type:<text>`, `tile:<title>`, `key:Escape`;
any button that could create/edit/delete content is rejected. → `202` with the self-check record;
`409` when the extension is not connected.

### `GET /selfcheck`

The latest self-check: `status` (`pending`, `done`, `expired`) and `result`
(a report with `ok`, `summary`, `controls[]` whose `status` is `found|missing|ambiguous|not_shown`).
`404` if none was ever requested.

### Extension-only routes

| Route | Description |
|---|---|
| `GET /selfcheck/next?wait_s=25` | Long-poll (0–30 s): the pending request, or `204` |
| `POST /selfcheck/:id/result` | Paired extension only (`403` otherwise). Body `{ "report": {...} , "error": null }` — exactly one of the two |
| `GET /extension/pairing?id=<32 characters a-p>` | `200 { "paired": true, "trusted": false }` — whether any extension is paired, and whether it is this id |

CLI: `scenewright selfcheck [--project <id>] [--json]`,
`scenewright pair-extension <id>`.
