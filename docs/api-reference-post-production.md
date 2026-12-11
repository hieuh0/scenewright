# Scenewright HTTP API — Post-production, review, publishing

**English** · [Tiếng Việt](api-reference-post-production.vi.md)


Part 3 of the API documentation. Conventions (base URL, error format, access protection)
are in [api-reference.md §1](api-reference.md#1-conventions).

## Contents

12. [Post-production: overlays, subtitles, film, TTS](#12-post-production)
13. [AI video review](#13-video-review)
14. [Publishing: thumbnails, branding, SEO](#14-publishing)
15. [Dashboard routes](#15-dashboard-routes)
16. [Extension WebSocket](#16-extension-websocket)
17. [Job error codes](#17-job-error-codes)

---

## 12. Post-production

Code: [`routes/post-production.ts`](../apps/server/src/routes/post-production.ts),
schema: [`post-publish/post-production.ts`](../packages/shared/src/post-publish/post-production.ts).
Requires `ffmpeg`/`ffprobe` (override with `FFMPEG_BIN`, `FFPROBE_BIN`). Film renders run
one at a time; TTS runs at most 2 at once.

### `GET /videos/:id/text-overlays` · `PUT /videos/:id/text-overlays`

A map keyed by the scene's `display_order` (as a string); at most 2 items per scene,
each item ≤ 40 characters; `style` ∈ `date` (cyan), `name`, `stat` (white), `cost` (yellow).

```json
PUT { "0": [{ "text": "938", "style": "date" }], "3": [{ "text": "Ngô Quyền", "style": "name" }] }
→ 200 { "file": ".../text_overlays.json", "scenes": 2, "items": 2 }
```

A key that is not a `display_order` of the video → `400` with `details.unknown_display_orders`.

### `POST /videos/:id/subtitles`

```json
{ "orientation": "VERTICAL", "buffer_s": 0.5, "default_scene_duration_s": 8 }
→ 200 { "srt": ".../<name>.srt", "vtt": ".../<name>.vtt", "cues": 12 }
```

### `POST /videos/:id/film`

Assembles the final film from the scenes' local clips.

```json
{
  "orientation": "VERTICAL",
  "fit_narration": true,
  "buffer_s": 0.5,
  "skip_head_s": 1,
  "sfx_volume": 0.3,
  "narration_volume": 1.5,
  "crossfade_chains": true,
  "crossfade_s": 0.5,
  "text_overlays": true,
  "subtitles": { "style": "cinematic_gold" },
  "music": { "path": "/Users/me/music/bed.mp3", "volume": 0.3, "fade_in_s": 2, "fade_out_s": 3 },
  "fps": 24
}
```

| Field | Default | Meaning |
|---|---|---|
| `fit_narration` | `true` | trims each narrated scene to the narration length + `buffer_s`; `false` = concatenate as-is |
| `skip_head_s` | 1 | drops the still frames at the start of each Flow clip (0–3) |
| `sfx_volume` / `narration_volume` | 0.3 / 1.5 | 0–2 |
| `crossfade_chains` | `true` | dissolves between consecutive `CONTINUATION` scenes |
| `subtitles.style` | | `cinematic_gold`, `clean_white`, `cyber_amber`, `emerald_hud` (burned into the picture) |
| `fps` | 24 | 12–60 |

```json
200 {
  "video_id": "v_1", "output": ".../<slug>_narrator_cut.mp4", "duration": 58.4,
  "width": 1080, "height": 1920, "orientation": "VERTICAL",
  "scenes": [{ "scene_id": "s_1", "display_order": 0, "source": "root", "narration": ".../<narration>.wav",
               "narration_duration": 6.2, "cut_duration": 6.7, "start": 0, "overlays": 1 }],
  "subtitles": { "srt": "...", "vtt": "...", "burned": true },
  "music": "/Users/me/music/bed.mp3"
}
```

`409` when the video has no scenes or clips are missing (`details.missing_display_orders`).

### TTS (OmniVoice, runs locally in Python)

Configured via `TTS_PYTHON_BIN`, `TTS_MODEL`, `TTS_DEVICE`, `TTS_SAMPLE_RATE`,
`WHISPER_MODEL` (for transcription). Voice templates are stored in `~/.scenewright/tts-templates/`.

| Route | Body | Response |
|---|---|---|
| `POST /tts/generate` | `text` (≤ 5000), `template` or `ref_audio`+`ref_text`, `instruct`, `speed` (0.5–2, default 1) | `200 { "audio_path": "...", "duration": 3.4 }` |
| `POST /videos/:id/narrate` | `template`, `instruct`, `ref_audio`, `ref_text`, `speed`, `from_scene`, `to_scene` | `200 { "video_id", "scenes": [{ "scene_id", "display_order", "narrator_text", "status": "COMPLETED|SKIPPED|FAILED", "audio_path", "duration", "error" }], "scenes_narrated", "scenes_skipped", ... }` |
| `GET /tts/templates` | | `200 VoiceTemplate[]` |
| `POST /tts/templates` | `name` (`[a-zA-Z0-9_-]{1,64}`), `text`, `instruct`, `speed` | `201 VoiceTemplate` |
| `POST /tts/templates/import` | `name`, `audio_path`, `ref_text` **or** `transcribe: true`, `instruct` | `201 VoiceTemplate` |
| `GET /tts/templates/:name` · `DELETE /tts/templates/:name` | | `200 VoiceTemplate` · `200 { "ok": true }` |

`VoiceTemplate`: `{ name, audio_path, text, instruct, duration, source: "generated" | "imported" }`.
Narrate skips scenes that already have a narration file; the default voice comes from
`project.narrator_voice` / `narrator_ref_audio`. Errors: `503` Python/TTS missing, `502` TTS failed.

---

## 13. Video review

Scores each scene's clip with an AI CLI (`claude`, `agy`, `codex`) or by hand
(`manual`). Schema: [`post-publish/review.ts`](../packages/shared/src/post-publish/review.ts).
Only one review runs at a time.

### `GET /cli-providers/roles` · `PATCH /cli-providers/roles`

```json
PATCH { "roles": { "video_review": { "provider": "claude", "model": null, "effort": null },
                   "seo_writer":   { "provider": "manual" } } }
→ 200 { "roles": { ... } }
```

GET also returns `known_roles` and `providers[]` (`provider`, `binary`, `installed`, `efforts`).

### `GET /cli-providers/:provider/models` · `POST /cli-providers/:provider/models/refresh`

→ `200 { "provider": "claude", "models": [...] }`. GET uses a 5-minute cache;
refresh runs at most once every 30 s per CLI.

### `POST /videos/:id/review`

```json
{ "mode": "light", "orientation": "VERTICAL", "scene_ids": ["s_1", "s_2"] }
```

`mode`: `light` or `deep` (sampling FPS is tuned with `REVIEW_FPS_LIGHT`/`REVIEW_FPS_DEEP`).

```json
200 {
  "video_id": "v_1", "mode": "light", "orientation": "VERTICAL",
  "overall_score": 7.8, "verdict": "good",
  "scene_reviews": [{
    "scene_id": "s_1", "overall_score": 8.1, "verdict": "good",
    "dimensions": { "character_consistency": 8, "prompt_adherence": 9, "motion_quality": 7,
                    "visual_fidelity": 8, "temporal_coherence": 8, "composition": 9 },
    "errors": [{ "severity": "MINOR", "time_range": "00:03-00:04", "description": "hand flickers" }],
    "usable_segments": [{ "time_range": "00:00-00:06", "score": 8.5 }],
    "fix_guide": "Keep hands out of frame...", "frames_analyzed": 16, "fps_used": 2,
    "has_critical_errors": false, "provider": "claude"
  }],
  "scenes_reviewed": 1, "scenes_skipped": 1,
  "skipped": [{ "scene_id": "s_2", "reason": "no local vertical clip" }]
}
```

`verdict`: `excellent | good | acceptable | poor | unusable`.

### `POST /scenes/:id/review`

Body `{ "mode", "orientation" }` → `200 SceneReview`. `409` if the scene has no local
clip yet or the `video_review` role is set to `manual`.

### `POST /videos/:id/review-sheets`

Only builds contact sheets for manual scoring → `200 { "video_id", "sheets": [...], "skipped": [...] }`.

### `POST /videos/:id/review-submit`

```json
{ "mode": "light", "orientation": "VERTICAL",
  "scores": [{ "scene_id": "s_1",
               "dimensions": { "character_consistency": 8, "prompt_adherence": 9, "motion_quality": 7, "visual_fidelity": 8, "temporal_coherence": 8, "composition": 9 },
               "errors": [], "usable_segments": [], "n_frames": 16, "fps": 4 }] }
```

→ `200 VideoReview` (same shape as `POST /videos/:id/review`).

---

## 14. Publishing

Code: [`routes/publishing.ts`](../apps/server/src/routes/publishing.ts). Channel
assets live in `~/.scenewright/youtube/channels/<channel>/`. Every `output_path` must be
an absolute path **inside the output directory** with the correct file extension.

| Route | Body | Response |
|---|---|---|
| `POST /thumbnails/compose` | `image_path`, `line1` (hook, ≤ 60), `line2` (context, ≤ 100), `channel` or `logo_path`, `output_path` (`.png`) | `200 { "output", "width": 1280, "height": 720 }` |
| `POST /brand/video` | `channel` (required), `video_path`, `intro`/`outro` (default `true`), `logo_size` (16–1000), `output_path` (`.mp4`) | `200 { "output", "duration", "width", "height", "intro", "outro", "logo": { "path", "size", "pad" }, "badge4k" }` |
| `POST /videos/:id/seo` | `channel`, `language`, `niche`, `draft` (leave empty to let the `seo_writer` role write it) | `200 { "titles": [{ "title", "chars" }], "description", "hashtags", "tags", "tag_chars", "dropped_tags", "timestamps", "written_by", "file" }` |
| `GET /youtube/channels/:channel` | | `200 { "channel", "icon": "<path>" \| null, "rules": {...} }` |

SEO `draft`: `titles[]` (1–5), `hook`, `summary`, `background`,
`chapters[{ scene, title }]`, `hashtags[]`, `tags[]`. The server applies YouTube limits
(tags ≤ 500 characters, description ≤ 5000, ≤ 15 hashtags) and writes `youtube_seo.json` next to the video.

---

## 15. Dashboard routes

| Route | Description |
|---|---|
| `GET /` , `GET /dashboard` | Redirect to `/dashboard/` |
| `GET /dashboard/*` | Static files from `apps/dashboard/dist` (override with `SCENEWRIGHT_DASHBOARD_DIR`) |
| `GET /local-media/scenes/:id/:orientation/:slot` | Streams scene media; `orientation` = `vertical|horizontal`, `slot` = `image|video|upscale|clip`. Supports `Range` |
| `GET /local-media/entities/:id` | The entity's reference image |
| `GET /local-media/videos/:id/:orientation` | The final film file |
| `GET /videos/:id/review-feedback` | Human ratings from the review board, keyed by scene id |
| `PUT /videos/:id/review-feedback` | Overwrites. `{ "<scene_id>": { "rating": "good|redo|skip", "text": "...", "history": [...], "ai_review": SceneReview } }`; unknown scene → `400` |

Only files the database points to (and that have a media extension) are served.

---

## 16. Extension WebSocket

`GET /ws/extension` (WebSocket upgrade) — **only** a Chrome extension, one at a time (it pairs itself; a pinned id refuses others)
(checked via the `Origin` header = `chrome-extension://<id>`); every other origin is
rejected with `403`. Messages are JSON, at most 1 MiB.

The protocol is defined by `ServerMessageSchema` and `ExtensionMessageSchema`
in [`flow-job.ts`](../packages/shared/src/flow-job.ts). Summary:

| Direction | Message types |
|---|---|
| Server → extension | `welcome`, `job.assign`, `job.reconcile`, `job.submit_decision`, `batch.assign`, `batch.reconcile`, `batch.send_decision`, `batch.download`, `jobs.collect`, `queue.paused`, `queue.resumed`, `extension.reload`, `abort` |
| Extension → server | `hello`, `keepalive`, `heartbeat`, `work.waiting`, `work.lost`, `job.submit_intent`, `job.submitted`, `job.status`, `job.downloaded`, `job.uploaded`, `job.character_saved`, `job.character_discarded`, `job.flow_project_created`, `job.voice_result`, `job.failed`, `batch.send_intent`, `batch.sent`, `batch.observed`, `batch.done`, `batch.failed`, `collect.done`, `warning` |

How these messages work together is described in
[project-workflow.md §4](project-workflow.md#4-job-lifecycle).

---

## 17. Job error codes

`QueueJob.error_code` (defined in `JobErrorCodeSchema`):

| Code | Meaning | What to do |
|---|---|---|
| `PREPARE_FAILED` | Could not prepare the composer (settings, attachments, prompt) | Run a self-check, look at the Flow tab |
| `WRONG_PROJECT` | The Flow tab is on a different project | Open the linked project |
| `ASSET_NOT_FOUND` | The reference asset was not found by title | Check `GET /projects/:id/flow-assets` |
| `NOT_ACCEPTED` | Flow did not accept the submit | Retry |
| `CREDIT_CEILING` | Credit ceiling exceeded | Raise `max_credits_*` or switch models |
| `CREDIT_COST_UNKNOWN` | The model's price is unknown | Set `credit_cost_estimates` |
| `OUT_OF_CREDITS` | The account is out of credits (nothing submitted) | Top up credits |
| `FLOW_REJECTED`, `UNSAFE_GENERATION`, `MINOR_INPUT_IMAGE` | Flow rejected it / safety filter | Fix the prompt or image |
| `TIMEOUT` | Exceeded `job_timeout_s` / `agent_timeout_s` | Reconcile or retry |
| `DOWNLOAD_FAILED` | Downloading the result failed | Reconcile |
| `VALIDATION_FAILED`, `VERIFICATION_FAILED` | The result does not match expectations | See `error_message` |
| `RECONCILE_NOT_FOUND` | Reconciliation found no result in Flow | Retry |
| `DEBUGGER_CANCELED`, `DEBUGGER_FAILED` | The Chrome debugger (used for real clicks) was cancelled/failed | Do not close the debugger bar; retry |
| `UNSUPPORTED` | The Flow UI lacks the feature | — |
| `CANCELLED` | Cancelled | — |
