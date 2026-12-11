# Scenewright HTTP API — Hậu kỳ, review, publishing

[English](api-reference-post-production.md) · **Tiếng Việt**


Phần 3 của tài liệu API. Quy ước chung (base URL, định dạng lỗi, bảo vệ truy cập)
nằm ở [api-reference.vi.md §1](api-reference.vi.md#1-quy-ước-chung).

## Mục lục

12. [Hậu kỳ: overlay, phụ đề, phim, TTS](#12-hậu-kỳ)
13. [Review video bằng AI](#13-review-video)
14. [Publishing: thumbnail, branding, SEO](#14-publishing)
15. [Route phục vụ dashboard](#15-route-phục-vụ-dashboard)
16. [WebSocket của extension](#16-websocket-của-extension)
17. [Bảng mã lỗi job](#17-bảng-mã-lỗi-job)

---

## 12. Hậu kỳ

Code: [`routes/post-production.ts`](../apps/server/src/routes/post-production.ts),
schema: [`post-publish/post-production.ts`](../packages/shared/src/post-publish/post-production.ts).
Cần `ffmpeg`/`ffprobe` (đổi bằng `FFMPEG_BIN`, `FFPROBE_BIN`). Render phim chạy
từng cái một; TTS tối đa 2 cùng lúc.

### `GET /videos/:id/text-overlays` · `PUT /videos/:id/text-overlays`

Map khóa là `display_order` của scene (dạng chuỗi); tối đa 2 mục mỗi cảnh,
mỗi mục ≤ 40 ký tự; `style` ∈ `date` (xanh cyan), `name`, `stat` (trắng), `cost` (vàng).

```json
PUT { "0": [{ "text": "938", "style": "date" }], "3": [{ "text": "Ngô Quyền", "style": "name" }] }
→ 200 { "file": ".../text_overlays.json", "scenes": 2, "items": 2 }
```

Khóa không phải `display_order` của video → `400` với `details.unknown_display_orders`.

### `POST /videos/:id/subtitles`

```json
{ "orientation": "VERTICAL", "buffer_s": 0.5, "default_scene_duration_s": 8 }
→ 200 { "srt": ".../<tên>.srt", "vtt": ".../<tên>.vtt", "cues": 12 }
```

### `POST /videos/:id/film`

Dựng phim cuối từ clip cục bộ của các scene.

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

| Trường | Mặc định | Ý nghĩa |
|---|---|---|
| `fit_narration` | `true` | cắt mỗi cảnh có narration về độ dài narration + `buffer_s`; `false` = nối nguyên |
| `skip_head_s` | 1 | bỏ các khung tĩnh đầu mỗi clip Flow (0–3) |
| `sfx_volume` / `narration_volume` | 0.3 / 1.5 | 0–2 |
| `crossfade_chains` | `true` | hòa tan giữa các cảnh `CONTINUATION` liền nhau |
| `subtitles.style` | | `cinematic_gold`, `clean_white`, `cyber_amber`, `emerald_hud` (đốt cứng vào hình) |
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

`409` khi video không có scene hoặc thiếu clip (`details.missing_display_orders`).

### TTS (OmniVoice, chạy Python cục bộ)

Cấu hình qua `TTS_PYTHON_BIN`, `TTS_MODEL`, `TTS_DEVICE`, `TTS_SAMPLE_RATE`,
`WHISPER_MODEL` (để phiên âm). Template giọng lưu ở `~/.scenewright/tts-templates/`.

| Route | Body | Response |
|---|---|---|
| `POST /tts/generate` | `text` (≤ 5000), `template` hoặc `ref_audio`+`ref_text`, `instruct`, `speed` (0.5–2, mặc định 1) | `200 { "audio_path": "...", "duration": 3.4 }` |
| `POST /videos/:id/narrate` | `template`, `instruct`, `ref_audio`, `ref_text`, `speed`, `from_scene`, `to_scene` | `200 { "video_id", "scenes": [{ "scene_id", "display_order", "narrator_text", "status": "COMPLETED|SKIPPED|FAILED", "audio_path", "duration", "error" }], "scenes_narrated", "scenes_skipped", ... }` |
| `GET /tts/templates` | | `200 VoiceTemplate[]` |
| `POST /tts/templates` | `name` (`[a-zA-Z0-9_-]{1,64}`), `text`, `instruct`, `speed` | `201 VoiceTemplate` |
| `POST /tts/templates/import` | `name`, `audio_path`, `ref_text` **hoặc** `transcribe: true`, `instruct` | `201 VoiceTemplate` |
| `GET /tts/templates/:name` · `DELETE /tts/templates/:name` | | `200 VoiceTemplate` · `200 { "ok": true }` |

`VoiceTemplate`: `{ name, audio_path, text, instruct, duration, source: "generated" | "imported" }`.
Narrate bỏ qua cảnh đã có file narration; giọng mặc định lấy từ
`project.narrator_voice` / `narrator_ref_audio`. Lỗi: `503` thiếu Python/TTS, `502` TTS chạy lỗi.

---

## 13. Review video

Chấm điểm clip từng cảnh bằng CLI AI (`claude`, `agy`, `codex`) hoặc thủ công
(`manual`). Schema: [`post-publish/review.ts`](../packages/shared/src/post-publish/review.ts).
Chỉ chạy một review mỗi lúc.

### `GET /cli-providers/roles` · `PATCH /cli-providers/roles`

```json
PATCH { "roles": { "video_review": { "provider": "claude", "model": null, "effort": null },
                   "seo_writer":   { "provider": "manual" } } }
→ 200 { "roles": { ... } }
```

GET trả thêm `known_roles` và `providers[]` (`provider`, `binary`, `installed`, `efforts`).

### `GET /cli-providers/:provider/models` · `POST /cli-providers/:provider/models/refresh`

→ `200 { "provider": "claude", "models": [...] }`. GET dùng cache 5 phút;
refresh tối đa một lần mỗi 30 s cho mỗi CLI.

### `POST /videos/:id/review`

```json
{ "mode": "light", "orientation": "VERTICAL", "scene_ids": ["s_1", "s_2"] }
```

`mode`: `light` hoặc `deep` (FPS lấy mẫu chỉnh bằng `REVIEW_FPS_LIGHT`/`REVIEW_FPS_DEEP`).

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

Body `{ "mode", "orientation" }` → `200 SceneReview`. `409` nếu cảnh chưa có clip
cục bộ hoặc role `video_review` đang là `manual`.

### `POST /videos/:id/review-sheets`

Chỉ tạo contact sheet để chấm tay → `200 { "video_id", "sheets": [...], "skipped": [...] }`.

### `POST /videos/:id/review-submit`

```json
{ "mode": "light", "orientation": "VERTICAL",
  "scores": [{ "scene_id": "s_1",
               "dimensions": { "character_consistency": 8, "prompt_adherence": 9, "motion_quality": 7, "visual_fidelity": 8, "temporal_coherence": 8, "composition": 9 },
               "errors": [], "usable_segments": [], "n_frames": 16, "fps": 4 }] }
```

→ `200 VideoReview` (cùng dạng `POST /videos/:id/review`).

---

## 14. Publishing

Code: [`routes/publishing.ts`](../apps/server/src/routes/publishing.ts). Tài sản
kênh nằm ở `~/.scenewright/youtube/channels/<channel>/`. Mọi `output_path` phải là
đường dẫn tuyệt đối **bên trong thư mục output** và đúng đuôi file.

| Route | Body | Response |
|---|---|---|
| `POST /thumbnails/compose` | `image_path`, `line1` (hook, ≤ 60), `line2` (ngữ cảnh, ≤ 100), `channel` hoặc `logo_path`, `output_path` (`.png`) | `200 { "output", "width": 1280, "height": 720 }` |
| `POST /brand/video` | `channel` (bắt buộc), `video_path`, `intro`/`outro` (mặc định `true`), `logo_size` (16–1000), `output_path` (`.mp4`) | `200 { "output", "duration", "width", "height", "intro", "outro", "logo": { "path", "size", "pad" }, "badge4k" }` |
| `POST /videos/:id/seo` | `channel`, `language`, `niche`, `draft` (bỏ trống để role `seo_writer` tự viết) | `200 { "titles": [{ "title", "chars" }], "description", "hashtags", "tags", "tag_chars", "dropped_tags", "timestamps", "written_by", "file" }` |
| `GET /youtube/channels/:channel` | | `200 { "channel", "icon": "<path>" \| null, "rules": {...} }` |

`draft` SEO: `titles[]` (1–5), `hook`, `summary`, `background`,
`chapters[{ scene, title }]`, `hashtags[]`, `tags[]`. Server áp giới hạn YouTube
(tags ≤ 500 ký tự, mô tả ≤ 5000, ≤ 15 hashtag) và ghi `youtube_seo.json` cạnh video.

---

## 15. Route phục vụ dashboard

| Route | Mô tả |
|---|---|
| `GET /` , `GET /dashboard` | Redirect tới `/dashboard/` |
| `GET /dashboard/*` | File tĩnh của `apps/dashboard/dist` (đổi bằng `SCENEWRIGHT_DASHBOARD_DIR`) |
| `GET /local-media/scenes/:id/:orientation/:slot` | Stream media cảnh; `orientation` = `vertical|horizontal`, `slot` = `image|video|upscale|clip`. Hỗ trợ `Range` |
| `GET /local-media/entities/:id` | Ảnh tham chiếu của entity |
| `GET /local-media/videos/:id/:orientation` | File phim cuối |
| `GET /videos/:id/review-feedback` | Đánh giá của người trên bảng review, khóa theo scene id |
| `PUT /videos/:id/review-feedback` | Ghi đè. `{ "<scene_id>": { "rating": "good|redo|skip", "text": "...", "history": [...], "ai_review": SceneReview } }`; scene lạ → `400` |

Chỉ file mà database trỏ tới (và có đuôi media) mới được phục vụ.

---

## 16. WebSocket của extension

`GET /ws/extension` (upgrade WebSocket) — **chỉ** extension Chrome, mỗi lúc một extension (tự pair; pin id thì từ chối extension khác)
(kiểm tra header `Origin` = `chrome-extension://<id>`); mọi origin khác bị từ
chối `403`. Tin nhắn tối đa 1 MiB, JSON.

Giao thức được định nghĩa bằng `ServerMessageSchema` và `ExtensionMessageSchema`
trong [`flow-job.ts`](../packages/shared/src/flow-job.ts). Tóm tắt:

| Chiều | Loại tin nhắn |
|---|---|
| Server → extension | `welcome`, `job.assign`, `job.reconcile`, `job.submit_decision`, `batch.assign`, `batch.reconcile`, `batch.send_decision`, `batch.download`, `jobs.collect`, `queue.paused`, `queue.resumed`, `extension.reload`, `abort` |
| Extension → server | `hello`, `keepalive`, `heartbeat`, `work.waiting`, `work.lost`, `job.submit_intent`, `job.submitted`, `job.status`, `job.downloaded`, `job.uploaded`, `job.character_saved`, `job.character_discarded`, `job.flow_project_created`, `job.voice_result`, `job.failed`, `batch.send_intent`, `batch.sent`, `batch.observed`, `batch.done`, `batch.failed`, `collect.done`, `warning` |

Cách các tin nhắn này phối hợp được mô tả ở
[project-workflow.vi.md §4](project-workflow.vi.md#4-vòng-đời-một-job).

---

## 17. Bảng mã lỗi job

`QueueJob.error_code` (định nghĩa ở `JobErrorCodeSchema`):

| Mã | Ý nghĩa | Hướng xử lý |
|---|---|---|
| `PREPARE_FAILED` | Không chuẩn bị được composer (thiết lập, đính kèm, prompt) | Chạy self-check, xem tab Flow |
| `WRONG_PROJECT` | Tab Flow đang ở project khác | Mở đúng project đã liên kết |
| `ASSET_NOT_FOUND` | Không tìm thấy asset tham chiếu theo tiêu đề | Kiểm tra `GET /projects/:id/flow-assets` |
| `NOT_ACCEPTED` | Flow không nhận lệnh submit | Retry |
| `CREDIT_CEILING` | Vượt trần credit | Tăng `max_credits_*` hoặc đổi model |
| `CREDIT_COST_UNKNOWN` | Không biết giá model | Đặt `credit_cost_estimates` |
| `OUT_OF_CREDITS` | Tài khoản hết credit (chưa submit) | Nạp credit |
| `FLOW_REJECTED`, `UNSAFE_GENERATION`, `MINOR_INPUT_IMAGE` | Flow từ chối / bộ lọc an toàn | Sửa prompt hoặc ảnh |
| `TIMEOUT` | Quá `job_timeout_s` / `agent_timeout_s` | Reconcile hoặc retry |
| `DOWNLOAD_FAILED` | Tải kết quả lỗi | Reconcile |
| `VALIDATION_FAILED`, `VERIFICATION_FAILED` | Kết quả không khớp kỳ vọng | Xem `error_message` |
| `RECONCILE_NOT_FOUND` | Đối soát không tìm thấy kết quả trên Flow | Retry |
| `DEBUGGER_CANCELED`, `DEBUGGER_FAILED` | Chrome debugger (dùng cho click thật) bị hủy/lỗi | Đừng đóng thanh debugger; retry |
| `UNSUPPORTED` | Flow UI không có tính năng | — |
| `CANCELLED` | Bị hủy | — |
