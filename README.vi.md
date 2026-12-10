<div align="center">

[English](README.md) · **Tiếng Việt**


# 🎬 Scenewright

**Biến kịch bản thành phim ngắn bằng Google Flow — tự động, nhưng như một người thật đang dùng.**

Server cục bộ quản lý dự án và hàng đợi · Extension Chrome điều khiển tab Flow đang mở ·
Hậu kỳ (lời dẫn, phụ đề, dựng phim) và chuẩn bị xuất bản YouTube

`Node ≥ 22` · `pnpm` · `TypeScript` · `Fastify` · `SQLite` · `React` · `Chrome MV3`

</div>

---

## Scenewright là gì?

Scenewright là một bộ công cụ chạy **trên máy của bạn** để sản xuất phim ngắn
(tài liệu, kể chuyện, lịch sử...) bằng các model ảnh và video của
[Google Flow](https://flow.google.com):

1. Bạn (hoặc một AI agent) mô tả **project → nhân vật/bối cảnh → video → các cảnh**.
2. Server xếp các việc sinh ảnh/video vào **hàng đợi**.
3. **Extension Chrome** thực hiện từng việc trong **tab Flow đang hiển thị** —
   điền prompt, đính kèm ảnh tham chiếu, bấm Generate, tải kết quả — giống hệt
   thao tác của người dùng.
4. Server **dựng phim cuối**: cắt theo lời dẫn, trộn âm thanh, chữ trên hình,
   phụ đề, nhạc nền; rồi tạo thumbnail và metadata SEO.

> **Nguyên tắc vàng:** Scenewright không bao giờ gọi API riêng của Flow. Mọi lần
> sinh đều qua giao diện hiển thị, có khoảng nghỉ ngẫu nhiên, có trần credit, và
> **dừng toàn bộ** khi Flow hiện cảnh báo cho tới khi chính bạn cho chạy tiếp.

## Tính năng

| | |
|---|---|
| 🧑‍🎨 **Nhất quán nhân vật** | Ảnh tham chiếu cho mỗi entity và Flow character (ngoại hình + giọng nói) được đính kèm vào mọi cảnh; Flow character có thể tạo từ ảnh chân dung và ảnh body của bạn, không cần prompt |
| 🖼️ **Ảnh cảnh** | Flow Agent (tối đa 10 ảnh/tin nhắn) hoặc click từng job; cảnh `CONTINUATION` là bản chỉnh sửa ảnh cảnh trước |
| 🎥 **Video cảnh** | Veo 3.1 Lite và Omni 1.2 Flash: khung đầu, khung đầu + cuối (nối chuỗi liền mạch), tham chiếu, chỉ văn bản |
| ⚡ **Cuốn chiếu** | Tối đa 4 lượt render cùng lúc trên Flow, mỗi lúc vẫn chỉ một cú click |
| 🛡️ **An toàn credit** | Ghi "ý định submit" trước mỗi click; kết quả không rõ được đối soát, không bao giờ gửi lại |
| 🔍 **Review bằng AI** | Chấm 6 tiêu chí mỗi clip qua CLI `claude` / `agy` / `codex`, hoặc chấm tay |
| 🎙️ **Hậu kỳ** | Lời dẫn TTS (OmniVoice), text overlay, phụ đề SRT/VTT, crossfade, nhạc nền |
| 📺 **Xuất bản** | Thumbnail 1280×720, intro/outro/logo kênh, tiêu đề + mô tả + tag theo giới hạn YouTube |
| 📊 **Dashboard** | Theo dõi project, hàng đợi, gallery, bảng review tại `http://127.0.0.1:8787/dashboard/`; upload ảnh của bạn cho nhân vật và cảnh |
| 🤖 **Thân thiện AI agent** | 38 skill `sw-*` trong [`skills/`](skills/README.md) là công thức gọi API từng bước |

## Kiến trúc

```mermaid
flowchart LR
  A["Bạn / AI agent<br/>skills · CLI · dashboard"] -->|HTTP| S["Server<br/>127.0.0.1:8787"]
  S <--> D[("SQLite")]
  S <-->|WebSocket| E["Extension Chrome"]
  E -->|click thật| F["Tab Google Flow"]
  E -->|tải về| O[("~/.scenewright/output")]
  S -->|ffmpeg · TTS| O
```

| Thư mục | Nội dung |
|---|---|
| [`apps/server`](apps/server) | API Fastify, SQLite, pipeline, điều phối hàng đợi, hậu kỳ, CLI `scenewright` |
| [`apps/extension`](apps/extension) | Extension Chrome MV3 điều khiển trang Flow |
| [`apps/dashboard`](apps/dashboard) | Giao diện React (Vite, Tailwind) |
| [`packages/shared`](packages/shared) | Schema zod dùng chung: dữ liệu, job, giao thức WebSocket |
| [`skills`](skills) | Skill `sw-*` cho AI agent và người dùng |
| [`docs`](docs) | Tài liệu API và workflow |
| [`plans`](plans) | Kế hoạch, báo cáo chạy thật, nhật ký phát triển |

## Bắt đầu nhanh

### Yêu cầu

- Node.js ≥ 22 và pnpm
- Google Chrome ≥ 120, tài khoản Google Flow
- `ffmpeg` / `ffprobe` (dựng phim) — tùy chọn: Python + OmniVoice (TTS), CLI `claude`/`codex`/`agy` (review, SEO)

### 1. Cài đặt và build

```bash
pnpm install
pnpm build
```

### 2. Chạy server

```bash
pnpm --filter @scenewright/server start
curl http://127.0.0.1:8787/health
# {"status":"ok","service":"scenewright-server"}
```

### 3. Nạp và pair extension

1. Mở `chrome://extensions`, bật **Developer mode**.
2. **Load unpacked** → chọn `apps/extension/dist`.
3. Chép id của extension rồi pair (chỉ một lần):

```bash
node apps/server/dist/cli.js pair-extension <extension-id>
```

### 4. Tạo phim đầu tiên

```bash
API=http://127.0.0.1:8787

# Project kèm nhân vật
PID=$(curl -s -X POST $API/projects -H 'Content-Type: application/json' -d '{
  "name": "Bach Dang 938", "language": "vi",
  "entities": [{ "name": "Ngo Quyen", "entity_type": "character", "description": "General, 40, leather armor" }]
}' | jq -r .id)

# Để extension tạo project Flow và liên kết (hoặc PUT với uuid project bạn tự tạo)
curl -s -X POST $API/projects/$PID/flow-project -H 'Content-Type: application/json' -d '{}'

# Video + một cảnh
VID=$(curl -s -X POST $API/projects/$PID/videos -H 'Content-Type: application/json' \
  -d '{"title":"Episode 1","orientation":"VERTICAL"}' | jq -r .id)
curl -s -X POST $API/videos/$VID/scenes -H 'Content-Type: application/json' \
  -d '{"prompt":"Ngo Quyen on a rock above a misty river at dawn","character_names":["Ngo Quyen"]}'

# Xếp hàng: ảnh tham chiếu → ảnh cảnh → video cảnh
curl -s -X POST $API/projects/$PID/reference-images -H 'Content-Type: application/json' -d '{}'
curl -s -X POST $API/videos/$VID/scene-images -H 'Content-Type: application/json' -d '{"orientation":"VERTICAL"}'
curl -s -X POST $API/videos/$VID/scene-videos -H 'Content-Type: application/json' -d '{"orientation":"VERTICAL","duration_s":8}'

# Theo dõi
curl -s $API/queue | jq '{extension_connected, pause, in_flight, counts}'
```

Mỗi bước sau chỉ có kết quả khi bước trước đã xong — xem trường `skipped[]` trong
response. Với AI agent, chạy `/sw-pipeline` để tự đi qua mọi bước.

## Tài liệu

| Tài liệu | Dành cho |
|---|---|
| [docs/project-workflow.vi.md](docs/project-workflow.vi.md) | Hiểu hệ thống: thành phần, luồng sản xuất phim, vòng đời job, xử lý sự cố, quy trình phát triển |
| [docs/api-reference.vi.md](docs/api-reference.vi.md) | API phần 1: quy ước chung, project, entity, video, scene, model |
| [docs/api-reference-flow.vi.md](docs/api-reference-flow.vi.md) | API phần 2: Flow project, pipeline, nhân vật, giọng, hàng đợi, self-check |
| [docs/api-reference-post-production.vi.md](docs/api-reference-post-production.vi.md) | API phần 3: hậu kỳ, review, publishing, dashboard, WebSocket, mã lỗi job |
| [skills/README.md](skills/README.md) | Danh mục skill `sw-*` theo từng giai đoạn sản xuất |

## Lệnh thường dùng

| Lệnh | Mục đích |
|---|---|
| `pnpm build` · `pnpm test` · `pnpm lint` · `pnpm typecheck` | Build / kiểm thử toàn monorepo |
| `scenewright queue status` | Trạng thái hàng đợi |
| `scenewright queue pause [lý do]` · `scenewright queue resume` | Tạm dừng / tiếp tục (chỉ người dùng) |
| `scenewright selfcheck [--project <id>] [--json]` | Kiểm tra extension tìm thấy mọi control Flow (không click) |
| `scenewright pair-extension [<id>]` | Pair hoặc xem extension đã pair |

`scenewright` là `apps/server/dist/cli.js` (dùng `pnpm link` hoặc gọi bằng `node`).

## Cấu hình

Dữ liệu người dùng nằm ngoài repo, tại `~/.scenewright/` (database, media,
template giọng, tài sản kênh YouTube). Biến môi trường chính:

| Biến | Mặc định | Ý nghĩa |
|---|---|---|
| `SCENEWRIGHT_PORT` | `8787` | Cổng server |
| `SCENEWRIGHT_HOME` | `~/.scenewright` | Thư mục dữ liệu |
| `SCENEWRIGHT_DB` | `<home>/scenewright.db` | File SQLite |
| `SCENEWRIGHT_OUTPUT_DIR` | `<home>/output` | Media của các project |
| `SCENEWRIGHT_EXTENSION_ID` | — | Pair extension không cần CLI |
| `FFMPEG_BIN`, `FFPROBE_BIN` | `ffmpeg`, `ffprobe` | Công cụ dựng phim |

Danh sách đầy đủ: [docs/project-workflow.vi.md §6](docs/project-workflow.vi.md#6-dữ-liệu-và-thư-mục).
Hàng đợi (khoảng nghỉ, trần credit, số lượt render song song...) chỉnh qua
`PATCH /queue/config`.

## Đóng góp

- Nhánh tính năng từ `develop`, PR vào `develop`; commit theo Conventional Commits.
- Đổi hợp đồng dữ liệu ở `packages/shared` trước, rồi server và extension.
- Đổi route thì cập nhật skill liên quan — `apps/server/test/skills.test.ts` sẽ báo lỗi nếu skill nhắc route không tồn tại.
- Chạy `pnpm test && pnpm lint && pnpm typecheck` trước khi mở PR.

## Giấy phép

Scenewright phát hành theo [Giấy phép MIT](LICENSE).

---

<details>
<summary><b>🤖 Dành cho AI agent</b> — tóm tắt máy đọc được</summary>

```yaml
project: scenewright
purpose: Produce short films with Google Flow by driving its visible web UI through a Chrome extension; never call Flow directly.
runtime: local only; server binds 127.0.0.1:8787 (SCENEWRIGHT_PORT)
monorepo: pnpm workspaces, Node >= 22, TypeScript, ESM
packages:
  apps/server: Fastify HTTP API + SQLite + job queue coordinator + ffmpeg/TTS post-production + CLI (dist/cli.js)
  apps/extension: Chrome MV3; WebSocket /ws/extension to the server; drives flow.google.com
  apps/dashboard: React UI served at /dashboard/
  packages/shared: zod schemas = source of truth for request/response and the WebSocket protocol
  skills: sw-*.md step-by-step recipes calling the HTTP API
source_of_truth:
  routes: apps/server/src/routes/index.ts
  schemas: packages/shared/src/
  queue_protocol: packages/shared/src/flow-job.ts
docs:
  workflow: docs/project-workflow.md
  api_core: docs/api-reference.md
  api_flow: docs/api-reference-flow.md
  api_post_production: docs/api-reference-post-production.md
  skills_index: skills/README.md
api_conventions:
  format: JSON; strict bodies reject unknown fields (400)
  errors: '{"error": string, "details"?: any}'
  generation_routes: return 202 with {queued: QueueJob[], skipped: [{id, reason}]}; always inspect skipped
  progress: GET /queue, GET /jobs?project_id=, scene/entity *_status fields
rules_for_agents:
  - Never resume the queue on your own after a Flow warning; POST /queue/resume needs {"confirm": true} and a human decision.
  - The queue never auto-retries; retry (POST /jobs/:id/retry) or reconcile (POST /jobs/:id/reconcile) only when the user wants it.
  - Set credit_cost_estimates for every model label in use, or submits are refused.
  - Flow asset titles must be unique; fix duplicates with PATCH /flow-assets/:id after renaming in Flow.
  - Video durations: "Veo 3.1 - Lite" only 8s; "Omni 1.2 Flash" 3-15s.
  - Media fields (*_url) are local file paths under SCENEWRIGHT_OUTPUT_DIR.
dev_commands: [pnpm install, pnpm build, pnpm test, pnpm lint, pnpm typecheck]
branching: feature branches from develop; main is the release branch; conventional commits
```

</details>
