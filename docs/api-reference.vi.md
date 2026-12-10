# Scenewright HTTP API — Tài liệu tham chiếu

[English](api-reference.md) · **Tiếng Việt**


Tài liệu mô tả từng route HTTP mà server Scenewright (`apps/server`) đăng ký: mục
đích, request (path, query, body), response và các lỗi thường gặp. Dành cho người
dùng, cho skill trong `skills/`, và cho AI agent gọi API.

> **Nguồn sự thật.** Schema request/response nằm trong `packages/shared/src/`
> (zod) và route nằm trong `apps/server/src/routes/`. Khi tài liệu này và code
> khác nhau, **code đúng**. Tài liệu chia hai phần: file này (CRUD, Flow, pipeline, queue) và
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
8. [Flow project và Flow asset](#8-flow-project-và-flow-asset)
9. [Pipeline sinh ảnh/video (xếp hàng, HTTP 202)](#9-pipeline-sinh-ảnhvideo)
10. [Hàng đợi (queue), job, batch](#10-hàng-đợi-queue-job-batch)
11. [Self-check và pairing extension](#11-self-check-và-pairing-extension)
12. [Hậu kỳ: overlay, phụ đề, phim, TTS](api-reference-post-production.vi.md#12-hậu-kỳ) — phần 2
13. [Review video bằng AI](api-reference-post-production.vi.md#13-review-video) — phần 2
14. [Publishing: thumbnail, branding, SEO](api-reference-post-production.vi.md#14-publishing) — phần 2
15. [Route phục vụ dashboard](api-reference-post-production.vi.md#15-route-phục-vụ-dashboard) — phần 2
16. [WebSocket của extension](api-reference-post-production.vi.md#16-websocket-của-extension) — phần 2
17. [Bảng mã lỗi job](api-reference-post-production.vi.md#17-bảng-mã-lỗi-job) — phần 2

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
| 403 | Ghi chéo origin, hoặc không phải extension đã pair |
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
| `flow_voice` | enum \| null | một trong 30 giọng Gemini, ví dụ `Achernar`, `Fenrir`, `Kore`, `Puck`; xem danh sách và nghe thử ở [Giọng Flow](#giọng-flow) |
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

Id không có trong catalog → `400`. Catalog nằm ở
[`services/model-catalog.ts`](../apps/server/src/services/model-catalog.ts).
Ở mọi route pipeline, `model_label` nhận **id hoặc nhãn UI**.

---

## 8. Flow project và Flow asset

Mỗi project Scenewright được liên kết với **một** project trên
`https://flow.google.com/project/<uuid>`.

### `GET /projects/:id/flow-project`

```json
200 { "flow_project_id": "1b2c...", "url": "https://flow.google.com/project/1b2c..." }
```

Chưa liên kết → cả hai trường là `null`.

### `PUT /projects/:id/flow-project`

Liên kết với project Flow đã tạo tay. Body
`{ "flow_project_id": "<uuid>" }` (phải đúng định dạng UUID). → `200` như trên.

### `POST /projects/:id/flow-project`

Xếp job `flow_project`: extension bấm "New project" trên trang chủ Flow, đặt tên
và báo id về để liên kết tự động.

```json
{ "title": "Bach Dang 938" }   // tùy chọn, mặc định là tên project
```

→ `202 QueueJob`. `409` nếu project đã liên kết, hoặc đã có job tạo project đang
chạy (để không bao giờ tạo trùng project Flow).

### `GET /projects/:id/flow-assets`

Mọi asset Flow mà project biết:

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

Sau khi đổi tên asset trong Flow (tiêu đề ảnh tham chiếu phải **duy nhất** vì
extension đính kèm theo tiêu đề). Body `{ "title": "Ngô Quyền v2" }` → `200 FlowAsset`.

---

## 9. Pipeline sinh ảnh/video

Code: [`apps/server/src/pipelines/`](../apps/server/src/pipelines/). Mọi route ở
đây chỉ **xếp job** và trả về ngay.

**Response chung** (trừ khi ghi khác):

```json
202 {
  "queued":  [ QueueJob, ... ],
  "skipped": [ { "id": "<scene hoặc entity id>", "reason": "scene already has an image (use force to regenerate)" } ]
}
```

**Driver** (`driver`):

- `agent` (mặc định cho ảnh): gom tối đa `batch_size` (≤ 10) ảnh vào **một tin
  nhắn Flow Agent**.
- `click`: extension điền composer và bấm Generate thật cho từng job. Video, chỉnh
  sửa ảnh `CONTINUATION`, upload và Flow character **luôn** là `click`.

### `POST /projects/:id/reference-images`

Sinh ảnh tham chiếu cho entity. `location` ra khung ngang, còn lại khung dọc.

```json
{ "driver": "agent", "entity_ids": ["e_1", "e_2"], "force": false, "model_label": "Nano Banana Pro" }
```

| Trường | Mặc định | Ghi chú |
|---|---|---|
| `driver` | `agent` | |
| `entity_ids` | mọi entity của project | id không thuộc project → `400` |
| `force` | `false` | sinh lại dù đã có ảnh |
| `model_label` | model ảnh mặc định | id hoặc nhãn UI |

Lý do bỏ qua thường gặp: `entity has no image_prompt`, `entity has a Flow
character; it needs no reference image`, `a reference image is already queued`,
`entity already has a reference image (use force to regenerate)`.

### `POST /videos/:id/scene-images`

```json
{ "orientation": "VERTICAL", "driver": "agent", "scene_ids": ["s_1"], "force": false, "model_label": "NANO_BANANA_PRO" }
```

`orientation` bắt buộc. Scene `ROOT`/`INSERT` được sinh kèm ảnh tham chiếu của
entity trong `character_names`; scene `CONTINUATION` thành job `click` chỉnh sửa
ảnh cảnh cha (bị bỏ qua với lý do `parent scene image is not in Flow yet` nếu cha
chưa có ảnh). Khi entity đã có Flow character, driver `click` đính kèm character
(ngoại hình + giọng) thay cho ảnh tham chiếu.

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

| Trường | Mặc định | Ghi chú |
|---|---|---|
| `orientation` | — | bắt buộc |
| `duration_s` | — | bắt buộc. **Veo 3.1 - Lite: chỉ 8**; **Omni 1.2 Flash: 3–15**. Sai → `400` |
| `mode` | `first_frame` | `first_frame` (ảnh cảnh làm khung đầu, job `i2v`), `first_last` (khung đầu + ảnh cảnh kế làm khung cuối), `reference` (Omni, tối đa 7 ảnh tham chiếu, job `r2v`), `text` (chỉ prompt, job `t2v`) |
| `resolution` | `720p` | hoặc `360p` |
| `chain` | `false` | mỗi cảnh chạy từ ảnh của nó sang ảnh cảnh kế với `transition_prompt` |

Prompt lấy theo thứ tự `video_prompt` → `prompt` (với `first_last` ưu tiên
`transition_prompt`). Nhân vật được nhắc trong prompt dưới dạng `@<tên>` được gõ
thành mention của Flow. Lý do bỏ qua: `scene image is not in Flow yet`,
`next scene image is not in Flow yet`, `a video is already queued`,
`scene has no video prompt`, tiêu đề Flow trùng lặp...

### `POST /videos/:id/upscale`

Luôn `422`: Flow UI không có nút upscale video.

```json
{ "error": "Unsupported: Flow has no video upscale control in its UI; upscaling is not supported.", "details": { "code": "UNSUPPORTED", "feature": "video_upscale" } }
```

### `POST /projects/:id/flow-characters`

Tạo **Flow character** (tên, tính cách, giọng) trên trang Characters của Flow. Ảnh của nhân vật
lấy theo thứ tự ưu tiên:

1. `portrait_path`: ảnh của bạn, upload bằng nút **Upload** của trang (không cần prompt);
2. ảnh tham chiếu của entity đã có trên Flow (**Add from project**);
3. `image_prompt` của entity, để Flow tự vẽ ("Describe your character…").

```json
{ "entity_ids": ["e_1"], "views": ["portrait", "body"] }
{ "entity_ids": ["e_1"], "portrait_path": "/Users/me/refs/lan-face.png", "body_path": "/Users/me/refs/lan-body.png" }
```

- `entity_ids` mặc định: mọi `character` và `creature`.
- `views`: ảnh bổ sung Flow vẽ trên trang character trước khi lưu (mỗi loại tối đa một lần).
- `portrait_path`, `body_path`: đường dẫn tuyệt đối tới file PNG, JPEG hoặc WebP trên máy chạy
  server (`POST /projects/:id/files` lưu ảnh gửi từ trình duyệt và trả về đường dẫn). Cần đúng một
  entity trong `entity_ids`. `body_path` được upload vào ô **Body** ("Create body" rồi Upload) thay
  vì để Flow vẽ, nên không dùng chung với view `body`. Trả `400` nếu file không phải ảnh hỗ trợ.
- Entity đã có Flow character bị bỏ qua (phải discard trước). Job character
  không bao giờ tự retry.

### `GET /projects/:id/flow-characters`

```json
200 [{ "project_id": "p_123", "character_id": "e_1", "flow_character_id": "3a9d...", "name": "Ngô Quyền", "voice": "Fenrir", "job_id": "j_7", "created_at": "...", "updated_at": "..." }]
```

### `POST /projects/:id/flow-characters/discard`

Đưa một Flow character vào thùng rác Flow (khôi phục được) và quên nó.

```json
{ "flow_character_id": "3a9d...-uuid", "name": "Ngô Quyền" }
```

→ `202 QueueJob`.

### Giọng Flow

Các giọng Flow character có thể dùng, để chọn giọng hợp với nhân vật (`flow_voice`) và
nghe thử trước. Extension đọc chúng từ tab **Voices** trong hộp chọn của ô soạn; không
lưu gì vào Flow và không tốn credit.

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

- `source`: `flow` khi extension đã đọc danh sách (`read_at` là lúc đọc); nếu chưa thì là
  `builtin`: 30 giọng như Flow hiển thị ngày 10/12/2026.
- `gender`: `female`, `male`, `ungendered` hoặc `null`, lấy từ phần đầu của `description`.
- `sample_url`: file mẫu có sẵn của Flow cho giọng đó (Preview phát file này khi không có
  câu mẫu), truy cập công khai.

#### `POST /projects/:id/flow-voices/refresh`

Xếp một job `voice` để đọc lại danh sách từ Flow (`click`). Nếu đang có job voice chưa
xong thì dùng lại job đó. `409` nếu project chưa liên kết Flow project. → `202 QueueJob`.

#### `POST /projects/:id/flow-voices/preview`

Cho Flow đọc một câu bằng một giọng (nút "Play preview" của Flow), ví dụ câu thoại tiếng
Việt của nhân vật. Job này cũng đọc lại danh sách giọng.

```json
{ "voice": "Kore", "text": "Xin chào, tôi là Lan.", "style": "Nói chậm, ấm áp" }
```

| Trường | Bắt buộc | Ghi chú |
|---|---|---|
| `voice` | ✓ | tên lấy từ `GET /flow-voices` (không phân biệt hoa thường) |
| `text` | ✓ | ≤ 120 ký tự (ô "Sample dialogue" của Flow) |
| `style` | | ≤ 500; ô "Customize performance" của Flow, giống `voice_style` của entity |

```json
202 { "status": "queued", "voice": "Kore", "key": "3f1c…", "url": "/flow-voices/previews/3f1c…", "job": { "id": "j_9", "kind": "voice", … } }
200 { "status": "ready",  "voice": "Kore", "key": "3f1c…", "url": "/flow-voices/previews/3f1c…" }
```

Bản nghe thử được lưu cache theo giọng, câu và style trong `~/.scenewright/voice-previews/`:
gửi lại đúng request đó sẽ nhận `200` ngay. Trong lúc job đang chạy, request giống hệt trả
về cùng job đó. Chờ job xong bằng `GET /jobs/<id>`, rồi phát `url`. `400` nếu giọng không có
trong danh sách hoặc câu dài quá 120 ký tự, `409` nếu chưa có Flow project.

#### `GET /flow-voices/previews/:key`

Trả file nghe thử (`audio/wav`, hỗ trợ `Range`). `404` cho đến khi job tạo nó chạy xong.

### `POST /projects/:id/uploads`

Upload một ảnh cục bộ vào project Flow (luôn `click`).

```json
{ "path": "/Users/me/refs/ngo-quyen.png", "entity_id": "e_1", "orientation": "VERTICAL" }
```

| Trường | Bắt buộc | Ghi chú |
|---|---|---|
| `path` | ✓ | đường dẫn tuyệt đối tới file PNG, JPEG hoặc WebP trên máy chạy server |
| `entity_id` | | ảnh thành ảnh tham chiếu của entity |
| `scene_id` | | ảnh thành ảnh của cảnh (khung hình đầu của video `first_frame`) |
| `orientation` | | `VERTICAL` / `HORIZONTAL`; mặc định suy từ chiều rộng và chiều cao của ảnh |

Flow yêu cầu xác nhận quyền sử dụng file được upload (popup "Rights to use this image"); extension
sẽ xác nhận thay bạn, vì vậy chỉ upload ảnh bạn có quyền sử dụng. Điều này cũng áp dụng cho ảnh
nhân vật của `POST /projects/:id/flow-characters`.

Chỉ một trong `entity_id`/`scene_id`. Muốn tạo Flow character từ ảnh của bạn, dùng
`portrait_path` / `body_path` của [`POST /projects/:id/flow-characters`](#post-projectsidflow-characters).
→ `202 QueueJob`.

### `POST /projects/:id/uploads/file`

Cùng chức năng upload, nhưng gửi ảnh trực tiếp trong body thay vì đường dẫn (các nút
**Tải ảnh lên** và **Tải ảnh cảnh lên** trên dashboard dùng endpoint này).
`Content-Type` phải là `image/png`, `image/jpeg` hoặc `image/webp`; tối đa 30 MB. Các trường
khác đặt trong query string:

```bash
curl -X POST "http://127.0.0.1:8787/projects/p_123/uploads/file?entity_id=e_1&file_name=ngo-quyen.png" \
  -H "Content-Type: image/png" --data-binary @ngo-quyen.png
```

Query: `entity_id`, `scene_id`, `orientation`, `file_name`. Server lưu file tại
`<output>/<project>/uploads/<tên>-<id>.<ext>` rồi xếp cùng loại job như `POST /projects/:id/uploads`.
`400` nếu body không phải ảnh PNG, JPEG hoặc WebP; `415` nếu `Content-Type` khác.
→ `202 QueueJob`.

### `POST /projects/:id/files`

Lưu một ảnh gửi trong body (cùng định dạng và giới hạn như trên) để dùng cho request sau, không
xếp job nào: nút **Tạo nhân vật từ ảnh** trên dashboard gửi ảnh chân dung và ảnh body tới đây, rồi
truyền các đường dẫn nhận được cho `POST /projects/:id/flow-characters`. Query: `file_name`.

```json
201 { "path": "/Users/me/.scenewright/output/bach_dang_1a2b3c4d/uploads/lan-face-5e6f7a8b.png", "file_name": "lan-face-5e6f7a8b.png" }
```

### `POST /projects/:id/thumbnail-jobs`

Xếp một job ảnh thumbnail.

```json
{ "prompt": "Epic battle on a river at dawn, wooden stakes", "character_names": ["Ngô Quyền"], "orientation": "HORIZONTAL", "driver": "agent", "variant": 1 }
```

→ **`201 QueueJob`**; `409` nếu nhân vật được nêu chưa có tham chiếu Flow dùng được.

---

## 10. Hàng đợi (queue), job, batch

Schema: [`packages/shared/src/flow-job.ts`](../packages/shared/src/flow-job.ts);
điều phối: [`queue/coordinator.ts`](../apps/server/src/queue/coordinator.ts).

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
- `active.kind`: `job` (một job click), `batch` (một batch Flow Agent), `collect`
  (lượt quét lưới kết quả).
- `in_flight`: các job click đã submit và đang render trong Flow.

### `POST /queue/pause`

Body `{ "detail": "đi ăn trưa" }` (tùy chọn). Không nhận việc mới; việc đã ở trong
Flow vẫn hoàn tất. → `200 { "pause": QueuePause }`.

### `POST /queue/resume`

Body **bắt buộc** `{ "confirm": true }` — chỉ con người được resume, nhất là sau
cảnh báo của Flow. → `200 { "pause": QueuePause }`.

### `GET /queue/config` · `PATCH /queue/config`

| Trường | Mặc định | Ràng buộc | Ý nghĩa |
|---|---|---|---|
| `min_delay_s` / `max_delay_s` | 20 / 45 | 0–3600, min ≤ max | khoảng nghỉ ngẫu nhiên giữa hai lần submit |
| `max_credits_per_job` | 50 | ≥ 0 | trần credit một lần sinh, kiểm tra trước mỗi submit |
| `max_credits_per_batch` | 500 | ≥ 0 | trần cho một batch Agent và tổng job đang render |
| `credit_cost_estimates` | `{}` | `{ "<nhãn model>": số }` | chi phí ước tính khi Flow không hiện giá; **không biết giá thì chặn submit** |
| `batch_size` | 10 | 1–10 | |
| `verification` | `text` | `text`, `text+vision`, `off` | cách kiểm tra kết quả batch Agent |
| `agent_timeout_s` / `job_timeout_s` | 600 / 600 | 30–3600 | |
| `max_in_flight` | 4 | 1–4 | số job click `image/i2v/r2v/t2v` render cùng lúc; `1` = giữ tab từ click tới download |
| `lease_ttl_s` | 300 | 30–3600 | |
| `ui_language` | `en` | | ngôn ngữ UI Flow |
| `download_roots` | `[~/Downloads]` | ≤ 10 đường dẫn tuyệt đối | thư mục extension được phép báo file tải về |

```json
PATCH /queue/config
{ "credit_cost_estimates": { "Nano Banana Pro": 0, "Veo 3.1 - Lite": 10 }, "max_in_flight": 2 }
```

→ `200 QueueConfig`.

### `GET /jobs?status=&project_id=&limit=`

`limit` 1–500, mặc định 100. → `200 QueueJob[]`.

### Đối tượng `QueueJob`

| Trường | Ghi chú |
|---|---|
| `id`, `provider` (`flow`) | |
| `kind` | `image`, `edit_image`, `i2v`, `r2v`, `t2v`, `upscale`, `upload`, `character`, `flow_project`, `voice` |
| `driver` | `agent` \| `click` |
| `status` | `QUEUED` → `CLAIMED` → `RUNNING` → `SUCCEEDED` \| `FAILED` \| `CANCELLED` |
| `prompt`, `orientation` | |
| `extra` | đích (`target`), `model_label`, `ingredients`, cấu hình `video`... |
| `progress`, `progress_message` | |
| `project_id`, `request_id`, `batch_id`, `retry_of` | |
| `submit_intent_at` | thời điểm ghi nhận ý định submit (trước cú click thật) |
| `media_id`, `flow_title`, `output_path` | kết quả trên Flow và file cục bộ |
| `error_code`, `error_message` | xem [bảng mã lỗi](api-reference-post-production.vi.md#17-bảng-mã-lỗi-job) |

### `GET /jobs/:id` → `200 QueueJob`

### `POST /jobs/:id/cancel`

Hủy job Flow chưa nhận, hoặc ngừng chờ job đang render (kết quả vẫn ở Flow).
→ `200 QueueJob`; `409` nếu job đã xong hoặc đang được đối soát.

### `POST /jobs/:id/retry`

Con người quyết định chạy lại job `FAILED`/`CANCELLED` (hàng đợi **không tự retry**).
Body `{ "driver": "click" }` (mặc định) hoặc `"agent"` cho job ảnh.
→ `201 QueueJob` (bản sao mới, `retry_of` trỏ về job cũ). Job `flow_project`
không được retry (`409`).

### `POST /jobs/:id/reconcile`

Với job đã thất bại **sau khi đã tới Flow** (có `submit_intent_at`): tìm kết quả
trên Flow và tải về thay vì sinh lại. → `202 QueueJob`; `409` nếu job thuộc batch
(dùng route batch) hoặc chưa từng submit.

### `GET /jobs/:id/upload-file`

Extension tải file của job upload đang chạy (stream nhị phân). `409` nếu job không chạy.

### `GET /batches` · `GET /batches/:id`

Batch Flow Agent; `GET /batches/:id` trả `{ ...batch, "jobs": QueueJob[] }`.

### `POST /batches/:id/reconcile`

Batch đã gửi tin nhắn tới Flow: mở lại các job lỗi và đối soát với Flow, **không gửi lại**.
→ `202 { ...batch, "jobs": [...], "reopened_jobs": <số> }`.

### CLI tương đương

```bash
scenewright queue status
scenewright queue pause "lý do"
scenewright queue resume
```

---

## 11. Self-check và pairing extension

Code: [`routes/selfcheck.ts`](../apps/server/src/routes/selfcheck.ts).

### `POST /selfcheck`

Yêu cầu extension kiểm tra các control trên tab Flow **chỉ bằng đọc DOM** (không click).

```json
{ "project_id": "p_123", "open": ["Settings", "key:Escape"] }
```

`project_id` mặc định là active project. `open` (≤ 8 bước) là "survey": bấm mở
tab/panel trước khi đọc; bước dạng `type:<text>`, `tile:<title>`, `key:Escape`;
mọi nút có thể tạo/sửa/xóa nội dung đều bị từ chối. → `202` bản ghi self-check;
`409` khi extension chưa kết nối.

### `GET /selfcheck`

Bản self-check mới nhất: `status` (`pending`, `done`, `expired`) và `result`
(báo cáo gồm `ok`, `summary`, `controls[]` với `status` `found|missing|ambiguous|not_shown`).
`404` nếu chưa từng yêu cầu.

### Route dành cho extension

| Route | Mô tả |
|---|---|
| `GET /selfcheck/next?wait_s=25` | Long-poll (0–30 s): yêu cầu đang chờ, hoặc `204` |
| `POST /selfcheck/:id/result` | Chỉ extension đã pair (`403` nếu không). Body `{ "report": {...} , "error": null }` — đúng một trong hai |
| `GET /extension/pairing?id=<32 ký tự a-p>` | `200 { "paired": true, "trusted": false }` — có extension nào đã pair chưa, và có phải id này không |

CLI: `scenewright selfcheck [--project <id>] [--json]`,
`scenewright pair-extension <id>`.
