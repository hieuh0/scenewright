# Scenewright HTTP API — Flow, pipelines, queue

**English** · [Tiếng Việt](api-reference-flow.vi.md)

Part 2 of the API documentation: the Flow project and its assets, the image, video,
character and voice pipelines, the job queue and the extension self-check. Conventions
(base URL, error format, access protection) are in [api-reference.md §1](api-reference.md#1-conventions).

## Contents

8. [Flow project and Flow assets](#8-flow-project-and-flow-assets)
9. [Generation pipelines](#9-generation-pipelines)
10. [Queue, jobs and batches](#10-queue-jobs-and-batches)
11. [Self-check and extension pairing](#11-self-check-and-extension-pairing)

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
{ "driver": "agent", "entity_ids": ["e_1", "e_2"], "force": false, "model_label": "Nano Banana 3" }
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
{ "orientation": "VERTICAL", "scene_ids": ["s_1"], "force": false, "model_label": "NANO_BANANA_3" }
```

`orientation` is required. `ROOT`/`INSERT` scenes are generated with the reference images of
the entities in `character_names`; `CONTINUATION` scenes become `click` jobs that edit
the parent scene's image (skipped with reason `parent scene image is not in Flow yet` if the parent
has no image yet). When an entity already has a Flow character, the `click` driver attaches the character
(appearance + voice) instead of the reference image.

`driver` is optional. Left out, each scene picks its own: `click` when it shows a Flow character
(an entity with one in `character_names`, or an `@<name>` mention of one in the prompt), `agent`
otherwise. Flow Agent attaches references by image title and cannot attach a Flow character, so
with `"driver": "agent"` given explicitly such a scene needs the entity's reference image; without
one it is skipped with `"<Name>" is a Flow character with no reference image; Flow Agent cannot
attach a Flow character, use driver "click"`.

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
| `mode` | `first_frame` | `first_frame` (scene image as first frame, `i2v` job), `first_last` (first frame + next scene's image as last frame), `reference` (Omni or Veo, up to 7 reference images, `r2v` job), `text` (prompt only, `t2v` job) |
| `resolution` | `720p` | or `360p` |
| `chain` | `false` | each scene runs from its own image to the next scene's image using `transition_prompt` (falls back to `video_prompt`); the last scene runs as `first_frame` |

The prompt is taken in the order `video_prompt` → `prompt` (`first_last` prefers
`transition_prompt`). Characters mentioned in the prompt as `@<name>` are typed
as Flow mentions. Skip reasons: `scene image is not in Flow yet`,
`next scene image is not in Flow yet`, `a video is already queued`,
`scene has no video prompt`, duplicate Flow titles...

The answer also carries `warnings` (`[{ "id", "reason" }]`): scenes that were queued but will
probably not come out as intended. Today one case: the model is `Veo 3.1 - Lite`, the prompt
mentions a Flow character that has a voice, and it holds a spoken line (a speech verb such as
`says` or a quoted line). Veo speaks in its own voice, so the reason suggests `Omni 1.2 Flash`.
The job is queued anyway; cancel it with `POST /jobs/:id/cancel` to switch models.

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
{ "entity_ids": ["e_1"], "portrait_path": "/Users/me/refs/lan-face.png", "views": ["body"], "body_prompt": "Full body of Lan in an indigo shirt and conical hat, barefoot, plain background" }
```

- `entity_ids` default: every `character` and `creature`.
- `views`: extra images Flow draws on the character page before saving (each kind at most once).
- `portrait_path`, `body_path`: absolute paths of PNG, JPEG or WebP files on the server's machine
  (`POST /projects/:id/files` keeps one sent from a browser and answers its path). They need exactly
  one entity in `entity_ids`. `body_path` is uploaded into the **Body** slot ("Create body", then
  Upload) instead of drawing one, so it cannot be combined with the `body` view. `400` if a file is
  not a supported image.
- `body_prompt` (≤ 4000): what "Create body" draws for the `body` view, instead of the prompt
  made from the entity's look ("Full body view of <name> alone, head to toe, …" plus its
  `description` without the story context). Needs the `body` view and exactly one entity.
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
{ "credit_cost_estimates": { "Nano Banana 3": 0, "Veo 3.1 - Lite": 10 }, "max_in_flight": 2 }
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
| `POST /selfcheck/:id/result` | Extension only (`403` for pages, or for other extensions when an id is pinned). Body `{ "report": {...} , "error": null }` — exactly one of the two |
| `GET /extension/pairing?id=<32 characters a-p>` | `200 { "paired": true, "trusted": true, "connected_elsewhere": false }` — `trusted` is false only when another id is pinned; `connected_elsewhere` is true while another extension holds the queue socket |

Pairing is automatic: without a pinned id, the extension that connects pairs
itself. The queue takes **one extension at a time**. A second extension
(another Chrome profile, or a second unpacked copy) is refused with `409`,
its badge shows `2X`, and `GET /queue` reports
`extension_conflict: { connected_id, refused_id, at }` (the dashboard shows it
in red) until one of them is turned off in `chrome://extensions`.
`scenewright pair-extension <id>` or `SCENEWRIGHT_EXTENSION_ID=<id>` is
optional: it pins the server to that id and refuses every other extension.

CLI: `scenewright selfcheck [--project <id>] [--json]`,
`scenewright pair-extension [<id>]`.
