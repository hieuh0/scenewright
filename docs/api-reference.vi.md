# Scenewright HTTP API — Tài liệu tham chiếu

[English](api-reference.md) · **Tiếng Việt**


Tài liệu mô tả từng route HTTP mà server Scenewright (`apps/server`) đăng ký: mục
đích, request (path, query, body), response và các lỗi thường gặp. Dành cho người
dùng, cho skill trong `skills/`, và cho AI agent gọi API.

> **Nguồn sự thật.** Schema request/response nằm trong `packages/shared/src/`
> (zod) và route nằm trong `apps/server/src/routes/`. Khi tài liệu này và code
> khác nhau, **code đúng**. Tài liệu chia ba phần: file này (quy ước chung và CRUD),
> [api-reference-flow.vi.md](api-reference-flow.vi.md) (Flow, pipeline, giọng, hàng đợi, self-check) và
> [api-reference-post-production.vi.md](api-reference-post-production.vi.md) (hậu kỳ,
> review, publishing, dashboard, WebSocket, mã lỗi). Danh sách route được đăng ký ở
> [`apps/server/src/routes/index.ts`](../apps/server/src/routes/index.ts).

## Mục lục

1. [Quy ước chung](#1-quy-ước-chung)
2. [Health](#2-health)
3. [Project](#3-project)
4. [Entity (nhân vật, bối cảnh, đạo cụ)](#4-entity)
5. [Video](#5-video)
6. [Scene](#6-scene)
7. [Active project, material, model](#7-active-project-material-model)
8. [Flow project và Flow asset](api-reference-flow.vi.md#8-flow-project-và-flow-asset) — phần 2
9. [Pipeline sinh ảnh/video (xếp hàng, HTTP 202)](api-reference-flow.vi.md#9-pipeline-sinh-ảnhvideo) — phần 2
10. [Hàng đợi (queue), job, batch](api-reference-flow.vi.md#10-hàng-đợi-queue-job-batch) — phần 2
11. [Self-check và pairing extension](api-reference-flow.vi.md#11-self-check-và-pairing-extension) — phần 2
12. [Hậu kỳ: overlay, phụ đề, phim, TTS](api-reference-post-production.vi.md#12-hậu-kỳ) — phần 3
13. [Review video bằng AI](api-reference-post-production.vi.md#13-review-video) — phần 3
14. [Publishing: thumbnail, branding, SEO](api-reference-post-production.vi.md#14-publishing) — phần 3
15. [Route phục vụ dashboard](api-reference-post-production.vi.md#15-route-phục-vụ-dashboard) — phần 3
16. [WebSocket của extension](api-reference-post-production.vi.md#16-websocket-của-extension) — phần 3
17. [Bảng mã lỗi job](api-reference-post-production.vi.md#17-bảng-mã-lỗi-job) — phần 3

---

## 1. Quy ước chung

| Mục | Giá trị |
|---|---|
| Base URL | `http://127.0.0.1:8787` (đổi cổng bằng `SCENEWRIGHT_PORT`) |
| Định dạng | JSON vào, JSON ra. Gửi `Content-Type: application/json` khi có body |
| Xác thực | Không có token. Server chỉ nghe trên loopback `127.0.0.1` |
| Id | Chuỗi mờ (1–128 ký tự). Flow media id / Flow project id là UUID dạng `xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx` |
| Thời gian | Chuỗi ISO-8601 (`created_at`, `updated_at`, ...) |
| Body nghiêm ngặt | Hầu hết body dùng `strictObject`: **trường lạ bị từ chối** với 400 |

### 1.1 Bảo vệ truy cập

- **Host guard** ([`http/host-guard.ts`](../apps/server/src/http/host-guard.ts)): header
  `Host` phải là `127.0.0.1:<port>`, `localhost:<port>` hoặc `[::1]:<port>`. Khác đi
  → `421 Misdirected request` (chống DNS rebinding).
- **Same-origin cho lệnh ghi** ([`dashboard/cors.ts`](../apps/server/src/dashboard/cors.ts)):
  request từ trình duyệt (có header `Origin`) với method khác `GET/HEAD/OPTIONS` từ
  origin lạ → `403`. curl và CLI không gửi `Origin` nên không bị ảnh hưởng.
  `SCENEWRIGHT_DASHBOARD_DEV=1` cho phép Vite dev (`:5173`);
  `SCENEWRIGHT_DASHBOARD_ORIGINS` thêm origin tùy chọn (phân tách bằng dấu phẩy).

### 1.2 Định dạng lỗi

Mọi lỗi trả về:

```json
{ "error": "Invalid request", "details": [{ "path": "name", "message": "Too small: expected string to have >=1 characters" }] }
```

| Mã | Ý nghĩa |
|---|---|
| 400 | Input sai schema (`details` liệt kê từng lỗi), hoặc dữ liệu tham chiếu không hợp lệ |
| 403 | Ghi chéo origin, hoặc không phải extension đã pin |
| 409 | Extension khác đang giữ socket hàng đợi (`extension_conflict` trong `GET /queue`) |
| 404 | `"<Resource> not found"` |
| 409 | Xung đột trạng thái (job không hủy được, vi phạm ràng buộc SQLite, thiếu clip...) |
| 421 | `Host` không phải loopback |
| 422 | Tính năng Flow UI không có (`details.code = "UNSUPPORTED"`) |
| 500 | Lỗi nội bộ (thông điệp bị ẩn), hoặc ffmpeg lỗi (thông điệp được giữ) |
| 502 | CLI/TTS bên ngoài chạy lỗi |
| 503 | Thiếu công cụ ngoài (ffmpeg, python TTS, CLI AI) |
| 504 | Công cụ ngoài quá thời gian |

### 1.3 Nguyên tắc sinh media

Server **không bao giờ** gọi trực tiếp Google Flow. Các route pipeline chỉ **xếp
job** vào hàng đợi (HTTP 202); extension Chrome thực hiện từng job trong tab Flow
đang mở, như một người dùng thật. Theo dõi tiến độ qua `GET /queue`,
`GET /jobs?project_id=...` và các trường `*_status` của scene/entity. Xem
[project-workflow.vi.md](project-workflow.vi.md) để hiểu toàn bộ luồng.

Media tải về được lưu thành file cục bộ trong
`$SCENEWRIGHT_OUTPUT_DIR` (mặc định `~/.scenewright/output/<project-slug>_<id8>/`).
Các trường `*_url` của scene/entity chứa **đường dẫn file cục bộ**, không hết hạn.

---

## 2. Health

### `GET /health`

Kiểm tra server sống và database dùng được.

```json
200 { "status": "ok", "service": "scenewright-server" }
```

---

## 3. Project

Schema: [`packages/shared/src/project.ts`](../packages/shared/src/project.ts).

### Đối tượng `Project`

| Trường | Kiểu | Ghi chú |
|---|---|---|
| `id` | string | |
| `name` | string | |
| `description`, `story` | string \| null | |
| `thumbnail_url` | string \| null | |
| `language` | string | mặc định `en` |
| `status` | `ACTIVE` \| `ARCHIVED` \| `DELETED` | |
| `user_paygate_tier` | `PAYGATE_TIER_ONE` \| `PAYGATE_TIER_TWO` | |
| `narrator_voice`, `narrator_ref_audio` | string \| null | giọng đọc mặc định khi narrate |
| `material` | string | id material (phong cách hình ảnh), mặc định `realistic` |
| `allow_music` | boolean | `true` thì prompt video giữ nhạc nền |
| `allow_voice` | boolean | `true` thì prompt video giữ thoại nhân vật |
| `video_model_family` | `veo` \| `omni_flash` | |
| `created_at`, `updated_at` | string | |

### `GET /projects?status=ACTIVE`

Liệt kê project; `status` tùy chọn. → `200 Project[]`.

### `POST /projects`

Tạo project, có thể kèm entity (tạo và liên kết trong cùng transaction).

```json
{
  "name": "Trận Bạch Đằng 938",
  "story": "Ngô Quyền cắm cọc trên sông Bạch Đằng...",
  "description": "Phim tài liệu ngắn",
  "language": "vi",
  "material": "realistic",
  "allow_music": false,
  "allow_voice": true,
  "video_model_family": "veo",
  "entities": [
    { "name": "Ngô Quyền", "entity_type": "character", "description": "Tướng quân, 40 tuổi, giáp da", "flow_voice": "Fenrir" },
    { "name": "Sông Bạch Đằng", "entity_type": "location" }
  ]
}
```

| Trường | Bắt buộc | Mặc định | Ràng buộc |
|---|---|---|---|
| `name` | ✔ | | 1–200 ký tự |
| `description`, `story` | | | ≤ 20 000 ký tự |
| `language` | | `en` | 2–16 ký tự |
| `user_paygate_tier` | | `PAYGATE_TIER_ONE` | |
| `material` | | `realistic` | phải tồn tại |
| `allow_music`, `allow_voice` | | `false` | |
| `video_model_family` | | `veo` | |
| `entities[]` | | | ≤ 200, mỗi phần tử theo [EntityCreate](#post-projectsidentities) |

→ `201 { ...Project, "entities": Entity[] }`

### `GET /projects/:id` → `200 Project` | `404`

### `PATCH /projects/:id`

Body: mọi trường của `Project` trừ `id`/timestamps, đều tùy chọn (`description`,
`story`, `thumbnail_url`, `narrator_voice`, `narrator_ref_audio` nhận `null`).
`material` mới phải tồn tại. → `200 Project`.

### `DELETE /projects/:id`

Xóa project và cascade (video, scene, job...). Hàng đợi bỏ job đang chạy nếu bị
xóa. → `200 { "ok": true }`.

---

## 4. Entity

Entity là chủ thể tham chiếu (nhân vật, bối cảnh, đạo cụ...). Ảnh tham chiếu của
nó được đính kèm vào mỗi lần sinh scene để chủ thể trông giống nhau qua các cảnh.
Schema: [`packages/shared/src/entity.ts`](../packages/shared/src/entity.ts).

### Đối tượng `Entity`

| Trường | Kiểu | Ghi chú |
|---|---|---|
| `id`, `name`, `slug` | string | |
| `entity_type` | `character` \| `location` \| `creature` \| `visual_asset` \| `generic_troop` \| `faction` | |
| `description`, `image_prompt` | string \| null | `image_prompt` được server dựng từ mô tả + material |
| `voice_description` | string \| null | ~30 từ |
| `reference_image_url` | string \| null | đường dẫn file ảnh tham chiếu cục bộ |
| `media_id` | string \| null | Flow media UUID của ảnh tham chiếu |
| `personality` | string \| null | tính cách cho Flow character (≤ 1000) |
| `flow_voice` | enum \| null | một trong 30 giọng Gemini, ví dụ `Achernar`, `Fenrir`, `Kore`, `Puck`; xem danh sách và nghe thử ở [Giọng Flow](api-reference-flow.vi.md#giọng-flow) |
| `voice_style` | string \| null | cách giọng biểu diễn (≤ 500) |

### `GET /projects/:id/entities` → `200 Entity[]`

### `POST /projects/:id/entities`

```json
{
  "name": "Ngô Quyền",
  "entity_type": "character",
  "description": "Tướng quân, 40 tuổi, giáp da nâu, râu ngắn",
  "voice_description": "Giọng trầm, chắc, chậm rãi",
  "personality": "Điềm tĩnh, quyết đoán",
  "flow_voice": "Fenrir",
  "voice_style": "Nói chậm, uy nghiêm"
}
```

`name` bắt buộc; `entity_type` mặc định `character`. → `201 Entity`.

### `PUT /projects/:id/entities/:entityId`

Liên kết một entity đã có vào project. → `200 { "ok": true }`.

### `DELETE /projects/:id/entities/:entityId`

Gỡ liên kết (không xóa entity). → `200 { "ok": true }` | `404`.

### `GET /entities/:id` → `200 Entity`

### `PATCH /entities/:id`

Body: `name`, `entity_type`, `description`, `image_prompt`, `voice_description`,
`reference_image_url`, `media_id`, `personality`, `flow_voice`, `voice_style`
(tất cả tùy chọn, phần lớn nhận `null`). → `200 Entity`.

### `DELETE /entities/:id` → `200 { "ok": true }`

---

## 5. Video

Một project có nhiều video (tập phim). Schema:
[`packages/shared/src/video.ts`](../packages/shared/src/video.ts).

### Đối tượng `Video`

`id`, `project_id`, `title`, `description`, `display_order`, `status`
(`DRAFT|PROCESSING|COMPLETED|FAILED`), `orientation` (`VERTICAL|HORIZONTAL|null`),
`vertical_url`, `horizontal_url`, `thumbnail_url`, `duration`,
`target_duration_s`, `resolution`, `privacy` (`public|unlisted|private`), `tags`,
`created_at`, `updated_at`.

### `GET /projects/:id/videos` → `200 Video[]`

### `POST /projects/:id/videos`

```json
{ "title": "Tập 1 — Cọc gỗ", "description": "...", "orientation": "VERTICAL", "target_duration_s": 60 }
```

`title` bắt buộc; `display_order` mặc định là cuối danh sách. → `201 Video`.

### `GET /videos/:id` · `PATCH /videos/:id` · `DELETE /videos/:id`

PATCH nhận mọi trường có thể sửa của `Video`. DELETE → `{ "ok": true }`.

---

## 6. Scene

Scene là một cảnh trong video. Mỗi scene theo dõi **hai hướng song song**
(dọc/ngang), mỗi hướng có 3 slot media (image, video, upscale) gồm `*_url`,
`*_media_id`, `*_status`. Schema:
[`packages/shared/src/scene.ts`](../packages/shared/src/scene.ts).

### Đối tượng `Scene` (rút gọn)

| Trường | Ghi chú |
|---|---|
| `id`, `video_id`, `display_order` | |
| `prompt` | mô tả cảnh (bắt buộc khi tạo) |
| `image_prompt`, `video_prompt` | prompt riêng cho ảnh / video; nếu `null` dùng `prompt` |
| `transition_prompt` | chuyển động từ cảnh này sang cảnh kế (dùng khi `chain`) |
| `narrator_text` | lời dẫn để TTS |
| `character_names` | tên/slug entity xuất hiện trong cảnh |
| `chain_type` | `ROOT` (mở chuỗi), `CONTINUATION` (ảnh là bản chỉnh sửa của ảnh cảnh cha), `INSERT` (chèn giữa) |
| `parent_scene_id` | cảnh cha của `CONTINUATION` |
| `source` | `root` \| `user` \| `system` |
| `{vertical,horizontal}_{image,video,upscale}_{url,media_id,status}` | `status` ∈ `PENDING|PROCESSING|COMPLETED|FAILED` |
| `{vertical,horizontal}_end_scene_media_id` | khung cuối khi nối chuỗi |
| `trim_start`, `trim_end`, `duration` | giây |

### `GET /videos/:id/scenes` → `200 Scene[]` (theo `display_order`)

### `POST /videos/:id/scenes`

```json
{
  "prompt": "Ngô Quyền đứng trên mỏm đá nhìn xuống dòng sông lúc bình minh",
  "image_prompt": "Wide shot, general on a rock above a misty river at dawn",
  "video_prompt": "Slow push-in, wind moves his cloak, river mist drifts",
  "narrator_text": "Năm 938, trên sông Bạch Đằng...",
  "character_names": ["Ngô Quyền", "Sông Bạch Đằng"],
  "chain_type": "ROOT"
}
```

| Trường | Mặc định | Ghi chú |
|---|---|---|
| `prompt` | — | bắt buộc |
| `display_order` | cuối video | với `INSERT`, các cảnh sau bị dời xuống |
| `chain_type` | `ROOT` | |
| `source` | `root` | |
| `character_names` | | ≤ 50 phần tử |

→ `201 Scene`.

### `DELETE /videos/:id/scenes?source=system`

Xóa hàng loạt scene theo nguồn (`system` mặc định, hoặc `user`) rồi đánh số lại.
→ `200 { "deleted": 3, "remaining": 12 }`.

### `GET /scenes/:id` · `PATCH /scenes/:id` · `DELETE /scenes/:id`

PATCH nhận prompt, chain, mọi slot media, `trim_*`, `duration`, `narrator_text`.
DELETE → `{ "ok": true }`.

---

## 7. Active project, material, model

### `GET /active-project`

```json
200 {
  "project_id": "p_123", "project_name": "Trận Bạch Đằng 938", "video_id": "v_1",
  "orientation": "VERTICAL", "material": "realistic", "status": "ACTIVE",
  "source": "explicit"
}
```

`source`: `explicit` (người dùng đặt), `fallback_most_recent` (project mới nhất),
`none` (chưa có project).

### `PUT /active-project` — body `{ "project_id": "p_123" }` → `200 ActiveProject`
### `DELETE /active-project` → `200 { "ok": true }`

### Material (phong cách hình ảnh)

Schema: [`packages/shared/src/material.ts`](../packages/shared/src/material.ts).
Có 13 material dựng sẵn; tối đa 50 material tùy chỉnh.

| Route | Mô tả |
|---|---|
| `GET /materials` | Danh sách `Material[]` |
| `GET /materials/:id` | Một material |
| `POST /materials` | Tạo tùy chỉnh → `201` |
| `DELETE /materials/:id` | `400` nếu là built-in, `409` nếu đang được project dùng |

```json
POST /materials
{
  "id": "ink_wash",
  "name": "Thủy mặc",
  "style_instruction": "Traditional East Asian ink wash painting, soft gradients",
  "environment_style_instruction": "Ink wash landscape, misty mountains",
  "negative_prompt": "photo, 3d render",
  "scene_prefix": "Ink wash painting.",
  "lighting": "Soft diffuse light"
}
```

`id`: slug chữ thường `^[a-z][a-z0-9_]{1,63}$`; `style_instruction` 10–2000 ký tự.
Response có thêm `is_builtin`.

### Model

| Route | Mô tả |
|---|---|
| `GET /models` | Catalog model Flow theo nhãn UI |
| `PATCH /models` | Đổi model mặc định |

```json
GET /models → 200
{
  "image_models": [
    { "id": "NANO_BANANA_3", "kind": "image", "ui_label": "Nano Banana 3", "family": null, "verified_in_ui": true },
    { "id": "NANO_BANANA_PRO", "kind": "image", "ui_label": "Nano Banana Pro", "family": null, "verified_in_ui": true },
    { "id": "NANO_BANANA_2_1", "kind": "image", "ui_label": "Nano Banana 2.1", "family": null, "verified_in_ui": true },
    { "id": "NANO_BANANA_2_LITE", "kind": "image", "ui_label": "Nano Banana 2 Lite", "family": null, "verified_in_ui": true }
  ],
  "video_models": [
    { "id": "VEO_3_1_LITE", "kind": "video", "ui_label": "Veo 3.1 - Lite", "family": "veo", "verified_in_ui": true },
    { "id": "OMNI_1_2_FLASH", "kind": "video", "ui_label": "Omni 1.2 Flash", "family": "omni_flash", "verified_in_ui": true }
  ],
  "default_image_model": "NANO_BANANA_3",
  "default_video_model": "VEO_3_1_LITE"
}

PATCH /models
{ "default_image_model": "NANO_BANANA_2_1", "default_video_model": "OMNI_1_2_FLASH" }
```

Id không có trong catalog → `400`. Catalog nằm ở
[`services/model-catalog.ts`](../apps/server/src/services/model-catalog.ts).
Ở mọi route pipeline, `model_label` nhận **id hoặc nhãn UI**.

Flow có những model ảnh nào tùy loại tài khoản (Ultra hay Pro) và đổi theo từng đợt phát hành, nên catalog giữ
đủ cả và tiện ích tự chuyển khi Flow thiếu model được yêu cầu: **Nano Banana 3** chuyển sang **Nano Banana 2.1**,
còn **Nano Banana Pro** chuyển sang Nano Banana 3 rồi 2.1. Job làm bằng model dự phòng có `extra.model_used` và
`progress_message` ghi model thật sự đã dùng, và bước kiểm tra credit tính theo giá của model đó. Nếu Flow thiếu cả
model lẫn mọi model dự phòng, job báo lỗi trước khi gửi bất cứ thứ gì.
