# Scenewright HTTP API — Flow, pipeline, hàng đợi

[English](api-reference-flow.md) · **Tiếng Việt**

Phần 2 của tài liệu API: Flow project và asset, pipeline sinh ảnh, video, nhân vật và
giọng, hàng đợi job và self-check của extension. Quy ước chung (base URL, định dạng lỗi,
bảo vệ truy cập) nằm ở [api-reference.vi.md §1](api-reference.vi.md#1-quy-ước-chung).

## Mục lục

8. [Flow project và Flow asset](#8-flow-project-và-flow-asset)
9. [Pipeline sinh ảnh/video](#9-pipeline-sinh-ảnhvideo)
10. [Hàng đợi (queue), job, batch](#10-hàng-đợi-queue-job-batch)
11. [Self-check và pairing extension](#11-self-check-và-pairing-extension)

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
{ "driver": "agent", "entity_ids": ["e_1", "e_2"], "force": false, "model_label": "Nano Banana 3" }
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
{ "orientation": "VERTICAL", "scene_ids": ["s_1"], "force": false, "model_label": "NANO_BANANA_3" }
```

`orientation` bắt buộc. Scene `ROOT`/`INSERT` được sinh kèm ảnh tham chiếu của
entity trong `character_names`; scene `CONTINUATION` thành job `click` chỉnh sửa
ảnh cảnh cha (bị bỏ qua với lý do `parent scene image is not in Flow yet` nếu cha
chưa có ảnh). Khi entity đã có Flow character, driver `click` đính kèm character
(ngoại hình + giọng) thay cho ảnh tham chiếu.

`driver` không bắt buộc. Bỏ trống thì mỗi scene tự chọn: `click` khi scene có Flow character
(entity có character trong `character_names`, hoặc prompt có `@<tên>` của một character), còn lại
`agent`. Flow Agent gắn tham chiếu theo tiêu đề ảnh và không gắn được Flow character, nên khi ghi
rõ `"driver": "agent"` thì scene như vậy cần ảnh tham chiếu của entity; không có thì bị bỏ qua với
lý do `"<Name>" is a Flow character with no reference image; Flow Agent cannot attach a Flow
character, use driver "click"`.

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
| `mode` | `first_frame` | `first_frame` (ảnh cảnh làm khung đầu, job `i2v`), `first_last` (khung đầu + ảnh cảnh kế làm khung cuối), `reference` (Omni hoặc Veo, tối đa 7 ảnh tham chiếu, job `r2v`), `text` (chỉ prompt, job `t2v`) |
| `resolution` | `720p` | hoặc `360p` |
| `chain` | `false` | mỗi cảnh chạy từ ảnh của nó sang ảnh cảnh kế với `transition_prompt` (trống thì dùng `video_prompt`); cảnh cuối chạy như `first_frame` |

Prompt lấy theo thứ tự `video_prompt` → `prompt` (với `first_last` ưu tiên
`transition_prompt`). Nhân vật được nhắc trong prompt dưới dạng `@<tên>` được gõ
thành mention của Flow. Lý do bỏ qua: `scene image is not in Flow yet`,
`next scene image is not in Flow yet`, `a video is already queued`,
`scene has no video prompt`, tiêu đề Flow trùng lặp...

Kết quả còn có `warnings` (`[{ "id", "reason" }]`): cảnh đã vào hàng đợi nhưng nhiều khả năng
không ra như ý. Hiện có một trường hợp: model là `Veo 3.1 - Lite`, prompt mention một Flow
character có giọng, và có câu thoại (động từ nói như `says` hoặc câu trong ngoặc kép). Veo nói
bằng giọng riêng nên lý do gợi ý `Omni 1.2 Flash`. Job vẫn được xếp hàng; huỷ bằng
`POST /jobs/:id/cancel` nếu muốn đổi model.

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
{ "entity_ids": ["e_1"], "portrait_path": "/Users/me/refs/lan-face.png", "views": ["body"], "body_prompt": "Full body of Lan in an indigo shirt and conical hat, barefoot, plain background" }
```

- `entity_ids` mặc định: mọi `character` và `creature`.
- `views`: ảnh bổ sung Flow vẽ trên trang character trước khi lưu (mỗi loại tối đa một lần).
- `portrait_path`, `body_path`: đường dẫn tuyệt đối tới file PNG, JPEG hoặc WebP trên máy chạy
  server (`POST /projects/:id/files` lưu ảnh gửi từ trình duyệt và trả về đường dẫn). Cần đúng một
  entity trong `entity_ids`. `body_path` được upload vào ô **Body** ("Create body" rồi Upload) thay
  vì để Flow vẽ, nên không dùng chung với view `body`. Trả `400` nếu file không phải ảnh hỗ trợ.
- `body_prompt` (≤ 4000): nội dung "Create body" vẽ cho view `body`, thay cho prompt tự ghép từ
  ngoại hình của entity ("Full body view of <tên> alone, head to toe, …" cộng `description` đã bỏ
  phần bối cảnh truyện). Cần view `body` và đúng một entity.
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
{ "credit_cost_estimates": { "Nano Banana 3": 0, "Veo 3.1 - Lite": 10 }, "max_in_flight": 2 }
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
| `POST /selfcheck/:id/result` | Chỉ extension (`403` với trang web, hoặc với extension khác khi đã pin một id). Body `{ "report": {...} , "error": null }` — đúng một trong hai |
| `GET /extension/pairing?id=<32 ký tự a-p>` | `200 { "paired": true, "trusted": true, "connected_elsewhere": false }` — `trusted` chỉ false khi đã pin một id khác; `connected_elsewhere` là true khi extension khác đang giữ socket hàng đợi |

Pair là tự động: khi chưa pin id nào, extension kết nối tới sẽ tự pair. Hàng
đợi chỉ nhận **một extension mỗi lúc**. Extension thứ hai (Chrome profile khác,
hoặc một bản unpacked thứ hai) bị từ chối với `409`, badge của nó hiện `2X`, và
`GET /queue` báo `extension_conflict: { connected_id, refused_id, at }`
(dashboard hiện màu đỏ) cho đến khi người dùng tắt một trong hai ở
`chrome://extensions`. `scenewright pair-extension <id>` hoặc
`SCENEWRIGHT_EXTENSION_ID=<id>` là tùy chọn: nó pin server vào id đó và từ chối
mọi extension khác.

CLI: `scenewright selfcheck [--project <id>] [--json]`,
`scenewright pair-extension [<id>]`.
