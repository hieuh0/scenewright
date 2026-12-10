# Scenewright API reference (for skills)

Base URL: `http://127.0.0.1:8787` (`SCENEWRIGHT_PORT` changes the port). Every
skill calls only the routes listed here; `apps/server/test/skills.test.ts`
fails if a skill names a route the server does not register.

Conventions:

- JSON in, JSON out. Send `-H 'Content-Type: application/json'` with every body.
- Errors come back as `{"error": "...", "details": ...}`: 400 invalid input,
  404 missing resource, 409 conflict, 422 unsupported in the Flow UI,
  502/503 an external tool failed or is missing.
- The server answers only to `127.0.0.1:<port>`, `localhost:<port>` or
  `[::1]:<port>` in the `Host` header (anything else gets 421), and refuses
  (403) a state-changing browser request whose `Origin` is not its own. curl
  and the CLI send no `Origin` and are not affected.
- Ids are opaque strings. Flow media ids are UUIDs
  (`xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx`), read from `/edit/<uuid>` links.
- Media is stored as local files under the project output directory
  (`$SCENEWRIGHT_OUTPUT_DIR`, default `~/.scenewright/output`, one folder
  `<project-slug>_<id8>/` per project). `*_url` fields on scenes and entities
  hold those local paths (an upload sent as a `path` keeps the path you gave;
  a raw image body is copied to `<project>/uploads/`). Nothing expires, so nothing needs refreshing.
- Generation never happens in the HTTP call. Pipelines queue jobs (HTTP 202);
  the browser extension works them in the visible Flow tab one click at a time;
  up to `max_in_flight` (default 4) `image`, `i2v`, `r2v` or `t2v` click jobs of
  one project render in Flow at once. Every other job runs alone.
  Watch progress with `GET /queue`, `GET /jobs?project_id=<PID>` and the scene
  or entity status fields.

## Health and diagnostics

| Method and path | Purpose |
|---|---|
| `GET /health` | Liveness, database included |
| `GET /queue` | Pause state, `extension_connected`, active work (`job`, `batch` or `collect`), `next_dispatch_at` (the pause between submits, or until a job whose prompt overlaps a cancelled or timed-out one may go: up to 15 minutes), `in_flight` (jobs rendering in Flow: `job_id`, `submitted_at`, `percent`), job counts |
| `POST /queue/pause` | `{"detail": "why"}` stops new work (work already in Flow finishes) |
| `POST /queue/resume` | `{"confirm": true}`; only a person resumes after a Flow warning |
| `GET /queue/config` / `PATCH /queue/config` | `min_delay_s`, `max_delay_s`, `max_credits_per_job`, `max_credits_per_batch` (one Flow Agent batch, and all click jobs rendering at once), `credit_cost_estimates` (by model label), `batch_size` (1-10), `verification` (`text`, `text+vision`, `off`), `agent_timeout_s`, `job_timeout_s`, `max_in_flight` (1-4, default 4: click jobs rendering at once; 1 holds the tab from click to download), `lease_ttl_s`, `ui_language`, `download_roots` |
| `GET /jobs?status=&project_id=&limit=` | Queue jobs with `driver`, `status`, `error_code`, `media_id`, `flow_title`, `output_path` |
| `GET /jobs/:id` | One job |
| `POST /jobs/:id/cancel` | Cancel a job that Flow does not have yet, or stop waiting for one rendering in Flow (`in_flight`; its result stays in Flow). 409 for a submitted job that is being reconciled |
| `POST /jobs/:id/retry` | `{"driver": "click"}` (default) or `{"driver": "agent"}` for image jobs; a person decides to retry a FAILED or CANCELLED job; 201 with the new job (409 for `flow_project` jobs) |
| `POST /jobs/:id/reconcile` | A failed job that already reached Flow (submit intent recorded): look for its result on Flow and download it instead of generating again. 409 for a job sent in a batch (use its batch) or never submitted |
| `GET /batches` / `GET /batches/:id` | Flow Agent batches with their message, verification and jobs |
| `POST /batches/:id/reconcile` | A finished batch whose message reached Flow: reopen its failed jobs and reconcile against Flow, never sending again |
| `POST /selfcheck` | `{"project_id": "<PID>"}` optional; asks the extension to check the Flow tab's controls (no clicks). 409 when the extension is not connected |
| `GET /selfcheck` | Latest self-check: `status` (`pending`, `done`, `expired`) and its `result` |
| `GET /extension/pairing?id=<extension id>` | `{paired, trusted}`: whether any extension is paired and whether it is this id (the extension uses it to show "not paired" instead of "server not reachable") |

CLI equivalents (run in `apps/server`, or anywhere `scenewright` is linked):
`scenewright queue status`, `scenewright queue pause [reason]`,
`scenewright queue resume`, `scenewright selfcheck [--project <PID>] [--json]`.

## Projects, entities, videos, scenes

| Method and path | Purpose |
|---|---|
| `GET /projects?status=ACTIVE` | List projects |
| `POST /projects` | Create: `name`, `story`, `description`, `language` (default `en`), `material` (default `realistic`), `allow_music`, `allow_voice`, `video_model_family` (`veo` or `omni_flash`), `entities[]` (created and linked atomically) |
| `GET /projects/:id` / `PATCH /projects/:id` / `DELETE /projects/:id` | Read, edit (also `narrator_voice`, `narrator_ref_audio`, `status`), delete (cascades) |
| `GET /projects/:id/entities` | Entities of a project, with `media_id` and `reference_image_url` |
| `POST /projects/:id/entities` | Add one entity: `name`, `entity_type` (`character`, `location`, `creature`, `visual_asset`, `generic_troop`, `faction`), `description`, `voice_description`, and for its Flow character `personality`, `flow_voice` (a Flow voice name such as `Achernar` or `Fenrir`), `voice_style` (how the voice performs). `PATCH /entities/:id` takes the same fields |
| `PUT /projects/:id/entities/:entityId` / `DELETE /projects/:id/entities/:entityId` | Link or unlink an existing entity |
| `GET /entities/:id` / `PATCH /entities/:id` / `DELETE /entities/:id` | Read, edit (`description`, `image_prompt`, `media_id`, ...), delete |
| `GET /projects/:id/videos` / `POST /projects/:id/videos` | List videos, or create one: `title`, `description`, `orientation` (`VERTICAL` or `HORIZONTAL`), `target_duration_s`, `display_order` |
| `GET /videos/:id` / `PATCH /videos/:id` / `DELETE /videos/:id` | Read, edit, delete a video |
| `GET /videos/:id/scenes` | Scenes in `display_order` |
| `POST /videos/:id/scenes` | Create: `prompt` (required), `image_prompt`, `video_prompt`, `transition_prompt`, `narrator_text`, `character_names[]`, `chain_type` (`ROOT`, `CONTINUATION`, `INSERT`), `parent_scene_id`, `display_order` (INSERT shifts later scenes), `source` |
| `DELETE /videos/:id/scenes?source=system` | Bulk-remove scenes of one source (`system` or `user`), then renumber |
| `GET /scenes/:id` / `PATCH /scenes/:id` / `DELETE /scenes/:id` | Read, edit (prompts, chain, `*_status`, `*_media_id`, `*_url`, `trim_*`, `narrator_text`), delete |
| `GET /active-project` / `PUT /active-project` / `DELETE /active-project` | Active project (`{"project_id": "<PID>"}`); falls back to the newest project |
| `GET /materials` / `POST /materials` / `GET /materials/:id` / `DELETE /materials/:id` | 13 built-in materials plus custom ones: `id`, `name`, `style_instruction`, `environment_style_instruction`, `negative_prompt`, `scene_prefix`, `lighting` |
| `GET /models` / `PATCH /models` | Flow model catalog by UI label; `{"default_image_model": "NANO_BANANA_PRO", "default_video_model": "VEO_3_1_LITE"}` |

## Flow project and assets

| Method and path | Purpose |
|---|---|
| `GET /projects/:id/flow-project` | The linked Flow project (`flow_project_id`, `url`) |
| `PUT /projects/:id/flow-project` | `{"flow_project_id": "<uuid from flow.google.com/project/<uuid>>"}`. Link a project you made in the Flow UI (or let the extension make one with `POST`) |
| `POST /projects/:id/flow-project` | `{"title": "..."}` (optional, defaults to the project name). Queues a `flow_project` job: the extension makes a new Flow project, titles it and links it (202). 409 when the project is already linked or such a job is open |
| `GET /projects/:id/flow-assets` | Every Flow asset the project knows: entity or scene, `title` (Flow's title), `media_id`, flags such as `duplicate_title` or `extra` |
| `PATCH /flow-assets/:id` | `{"title": "..."}` after renaming the asset in Flow (reference titles must be unique) |

## Generation pipelines (queued, HTTP 202)

All take `driver` where it applies: `agent` (default, one Flow Agent message per
batch of up to `batch_size` images) or `click` (the extension fills the composer
and makes one real click on Generate per job). Answers are
`{"queued": [jobs], "skipped": [{"id", "reason"}]}`.

| Method and path | Body |
|---|---|
| `POST /projects/:id/reference-images` | `driver`, `entity_ids[]` (default all), `force`, `model_label` (e.g. `"Nano Banana Pro"`). Locations are landscape, everything else portrait |
| `POST /videos/:id/scene-images` | `orientation` (required), `driver`, `scene_ids[]`, `force`, `model_label`. ROOT and INSERT scenes are generated with their entities' references; CONTINUATION scenes become `click` edits of the parent's image once the parent exists in Flow |
| `POST /projects/:id/flow-characters` | `entity_ids[]` (default: every character and creature), `views[]` (`portrait`, `body`: extra pictures Flow draws), `body_prompt` (what the `body` view draws instead of the prompt made from the entity's look; one entity only), `portrait_path` / `body_path` (your own pictures). Makes a Flow character per entity from its uploaded portrait, else its reference image in Flow, else a picture Flow draws from its `image_prompt`, with its name, personality, `flow_voice` and `voice_style`. `portrait_path` / `body_path` are absolute local files and need exactly one entity (`body_path` cannot combine with the `body` view). Always `click`; free (image model). The queue never retries a character job on its own; one that fails after the image was picked moves its draft to Flow's trash. An entity that already has a Flow character is skipped: discard it first to make a new one (two characters with one name would make every pick ambiguous) |
| `GET /projects/:id/flow-characters` | The project's Flow characters. Once an entity has one, `click` scene images and `reference` videos attach the character (look and voice) from the picker's Characters tab instead of the reference image, and any prompt can mention it as `@name`; Flow Agent batches keep the reference image |
| `POST /projects/:id/flow-characters/discard` | `flow_character_id` (the uuid in the character page URL), `name` (its card's name in Flow's Characters list). Queues a character job (202) that moves that character to Flow's trash (restorable there), then forgets it. A character job that fails after picking its image trashes its own draft |
| `GET /flow-voices` | Flow's character voices: `name`, `gender`, `description` ("Female, firm, mid pitch"), `sample_url` (Flow's stock sample, public). Pick `flow_voice` from here to suit the character |
| `POST /projects/:id/flow-voices/preview` | `{"voice": "Kore", "text": "<line ≤120 chars>", "style": "<optional performance>"}`. Flow speaks the line in that voice: `200` with `url` when cached, else `202` with the `voice` job; play `url` once the job succeeded. Needs a linked Flow project |
| `POST /projects/:id/flow-voices/refresh` | Queue a `voice` job that re-reads the voice list from Flow (202) |
| `GET /flow-voices/previews/:key` | The preview WAV |
| `POST /projects/:id/uploads` | `path` (absolute local image), `entity_id` or `scene_id`, `orientation`. Always `click` (Flow's upload control) |
| `POST /videos/:id/scene-videos` | `orientation` (required), `duration_s` (required; Veo 3.1 - Lite only 8, Omni 1.2 Flash 3-15), `mode` (`first_frame` default, `first_last`, `reference`, `text`), `resolution` (`720p` default or `360p`), `model_label`, `scene_ids[]`, `force`, `chain` (each scene runs into the next scene's image with `transition_prompt`). Always `click` |
| `POST /videos/:id/upscale` | Always 422 `UNSUPPORTED`: Flow's UI has no video upscale |
| `POST /projects/:id/thumbnail-jobs` | `prompt`, `character_names[]`, `orientation` (default `HORIZONTAL`), `driver`, `variant`. Answers 201 with the single queued job (listed by `GET /jobs?project_id=`); 409 when a named character has no usable Flow reference |

## Post-production

| Method and path | Body or purpose |
|---|---|
| `GET /videos/:id/text-overlays` / `PUT /videos/:id/text-overlays` | Map keyed by scene `display_order`: `{"0": [{"text": "1944", "style": "date"}]}`; styles `date`, `name`, `stat`, `cost`; at most 2 per scene, 40 characters each |
| `POST /videos/:id/subtitles` | `orientation`, `buffer_s`, `default_scene_duration_s`; writes SRT and VTT |
| `POST /videos/:id/film` | Final film: `orientation`, `fit_narration` (default true; false is a plain concat), `buffer_s`, `skip_head_s`, `sfx_volume`, `narration_volume`, `crossfade_chains`, `crossfade_s`, `text_overlays`, `subtitles: {"style": "cinematic_gold"}`, `music: {"path", "volume", "fade_in_s", "fade_out_s"}`, `fps` |
| `POST /tts/generate` | One clip: `text`, `template` or `ref_audio` + `ref_text`, `instruct`, `speed` |
| `POST /videos/:id/narrate` | Narrate every scene's `narrator_text`: `template`, `instruct`, `ref_audio`, `ref_text`, `speed`, `from_scene`, `to_scene` |
| `GET /tts/templates` / `POST /tts/templates` | List, or create a voice template: `name`, `text`, `instruct`, `speed` |
| `POST /tts/templates/import` | Import a recording: `name`, `audio_path`, `ref_text` or `transcribe: true`, `instruct` |
| `GET /tts/templates/:name` / `DELETE /tts/templates/:name` | Read or delete one template |

## Review

| Method and path | Body or purpose |
|---|---|
| `POST /videos/:id/review` | AI review of every scene clip: `mode` (`light` or `deep`), `orientation`, `scene_ids[]` |
| `POST /scenes/:id/review` | One scene: `mode`, `orientation` |
| `POST /videos/:id/review-sheets` | Contact sheets only, for hand scoring (provider `manual`) |
| `POST /videos/:id/review-submit` | Hand scores: `mode`, `orientation`, `scores[]` with `scene_id`, `dimensions`, `errors`, `usable_segments` |
| `GET /cli-providers/roles` / `PATCH /cli-providers/roles` | Which CLI (`claude`, `agy`, `codex`, `manual`), model and effort each role uses (`video_review`, `seo_writer`) |
| `GET /cli-providers/:provider/models` | Models a CLI offers (cached for 5 minutes) |
| `POST /cli-providers/:provider/models/refresh` | Re-read a CLI's models now; at most once per 30 s per CLI (a sooner call gets the cached list) |

## Publishing

| Method and path | Body or purpose |
|---|---|
| `POST /thumbnails/compose` | `image_path`, `line1` (hook), `line2` (context), `channel` or `logo_path`, `output_path`; 1280x720 |
| `POST /brand/video` | `channel`, `video_path`, `intro`, `outro`, `logo_size`, `output_path` |
| `POST /videos/:id/seo` | `channel`, `language`, `niche`, `draft` (or omit it to let the `seo_writer` CLI role write one) |
| `GET /youtube/channels/:channel` | Channel icon path (`null` if missing) and SEO rules from `channel_rules.json` |

## Not in the API on purpose

- Refreshing media URLs: files are stored locally and never expire.
- Music generation and YouTube upload: the film takes an existing music file, and the user uploads the film, SEO text and thumbnail in YouTube Studio.
- Video upscale: the Flow UI has none (422).
- Any direct call to Flow: every generation goes through the visible UI.
