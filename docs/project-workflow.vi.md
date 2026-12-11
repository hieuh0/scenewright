# Scenewright — Workflow của dự án

[English](project-workflow.md) · **Tiếng Việt**


Tài liệu mô tả **cách Scenewright vận hành từ đầu đến cuối**: các thành phần,
luồng sản xuất một bộ phim, vòng đời của một job trên Google Flow, các nguyên tắc
an toàn, và quy trình phát triển mã nguồn. Chi tiết từng route nằm ở
[api-reference.vi.md](api-reference.vi.md),
[api-reference-flow.vi.md](api-reference-flow.vi.md) và
[api-reference-post-production.vi.md](api-reference-post-production.vi.md).
Agent sửa code tạo project, nhân vật, ảnh cảnh hoặc video: đọc
[generation-workflow.md](generation-workflow.md) trước. Tool AI và app gọi API: nạp
[ai-api-guide.md](ai-api-guide.md).

## 1. Ý tưởng cốt lõi

Scenewright biến một kịch bản thành phim ngắn bằng **Google Flow**
(`flow.google.com`), nhưng **không bao giờ gọi API riêng của Flow**. Mọi lần sinh
ảnh/video đều diễn ra trong **tab Flow đang hiển thị**, do một extension Chrome
điều khiển như một người dùng thật: điền prompt, đính kèm ảnh tham chiếu, bấm
Generate, chờ kết quả, tải về.

Lý do thiết kế:

| Quyết định | Vì sao |
|---|---|
| Chỉ đi qua UI hiển thị | Giữ tài khoản người dùng an toàn, không dùng endpoint không công khai |
| Server giữ hàng đợi, extension chỉ "làm tay" | Trạng thái bền vững trong SQLite; extension có thể reload mà không mất việc |
| Ghi "ý định submit" trước mỗi cú click | Job có kết quả không rõ sẽ được **đối soát** trên Flow, không bao giờ submit lại (tránh tốn credit đôi) |
| Dừng toàn bộ hàng đợi khi Flow cảnh báo | "Unusual activity", captcha... chỉ con người được resume |
| Không tự retry | Retry tốn credit; con người quyết định |
| Media lưu file cục bộ | Không có URL ký hết hạn, không cần "refresh" |

## 2. Thành phần

```mermaid
flowchart LR
  subgraph User["Người dùng / AI agent"]
    Skills["skills/sw-*.md<br/>(công thức từng bước)"]
    CLI["CLI scenewright"]
    Dash["Dashboard (React)<br/>/dashboard/"]
  end
  subgraph Server["apps/server (Fastify, 127.0.0.1:8787)"]
    API["HTTP API<br/>routes/"]
    Pipe["Pipelines<br/>(xếp job)"]
    Queue["QueueCoordinator<br/>(điều phối)"]
    Post["Hậu kỳ<br/>ffmpeg · TTS · review · SEO"]
    DB[("SQLite<br/>~/.scenewright/scenewright.db")]
  end
  subgraph Chrome["Chrome"]
    Ext["apps/extension<br/>(MV3)"]
    Flow["Tab flow.google.com"]
  end
  Files[("~/.scenewright/output/<br/>ảnh · clip · phim")]

  Skills -->|curl| API
  CLI --> API
  Dash --> API
  API --> Pipe --> DB
  Queue <--> DB
  Queue <-->|WebSocket /ws/extension| Ext
  Ext -->|DOM + click thật| Flow
  Ext -->|chrome.downloads| Files
  Post --> Files
  API --> Post
```

| Thành phần | Thư mục | Vai trò |
|---|---|---|
| Server | [`apps/server`](../apps/server) | API HTTP, SQLite, pipeline xếp job, coordinator hàng đợi, hậu kỳ, CLI `scenewright` |
| Extension | [`apps/extension`](../apps/extension) | Service worker giữ WebSocket tới server; content script điều khiển trang Flow (driver click, agent, collect, character, project) |
| Dashboard | [`apps/dashboard`](../apps/dashboard) | Giao diện React: project, hàng đợi, gallery, bảng review, cài đặt. Được server phục vụ ở `/dashboard/` |
| Shared | [`packages/shared`](../packages/shared) | Schema zod dùng chung: entity, scene, job, giao thức WebSocket, self-check |
| Skills | [`skills/`](../skills) | Công thức cho AI agent và người dùng, mỗi skill gọi API server. Chỉ mục: [`skills/README.md`](../skills/README.md) |

## 3. Luồng sản xuất một bộ phim

Mỗi bước tương ứng một skill (`/sw-...`) và một nhóm route.

```mermaid
flowchart TD
  A[0. Chuẩn bị: server, extension, pair] --> B[1. Nghiên cứu & viết kịch bản]
  B --> C[2. Tạo project + entity + video + scene]
  C --> D[3. Liên kết / tạo Flow project]
  D --> E[4. Ảnh tham chiếu entity]
  E --> F[5. Flow character - tùy chọn]
  F --> G[6. Ảnh từng cảnh]
  G --> H[7. Video từng cảnh]
  H --> I[8. Review AI & sửa cảnh yếu]
  I -->|cảnh kém| H
  I --> J[9. Lời dẫn TTS + text overlay]
  J --> K[10. Dựng phim cuối]
  K --> L[11. Thumbnail, branding, SEO]
  L --> M[Người dùng tự upload lên YouTube Studio]
```

| # | Bước | Skill | Route chính |
|---|---|---|---|
| 0 | Khởi động server, mở Chrome có extension (tự pair) | `sw-doctor` | `GET /queue`, `scenewright selfcheck` |
| 1 | Kiểm chứng dữ kiện, viết kịch bản | `sw-research`, `sw-scriptwriter` | — |
| 2 | Tạo project (kèm entity), video, scene; đặt active project | `sw-create-project` | `POST /projects`, `POST /projects/:id/videos`, `POST /videos/:id/scenes`, `PUT /active-project` |
| 3 | Liên kết project Flow (tạo tay rồi `PUT`, hoặc để extension tạo bằng `POST`) | `sw-create-project` | `PUT` / `POST /projects/:id/flow-project` |
| 4 | Sinh ảnh tham chiếu cho nhân vật/bối cảnh/đạo cụ | `sw-gen-refs` | `POST /projects/:id/reference-images` |
| 5 | Tạo Flow character (ngoại hình + giọng) từ ảnh chân dung và ảnh body của bạn, ảnh tham chiếu hoặc prompt | — | `POST /projects/:id/flow-characters` |
| 6 | Sinh ảnh cảnh theo từng "đợt" (cảnh cha trước, `CONTINUATION` sau) | `sw-gen-images` | `POST /videos/:id/scene-images` |
| 7 | Sinh video cho từng cảnh (hoặc nối chuỗi) | `sw-gen-videos`, `sw-gen-chain-videos` | `POST /videos/:id/scene-videos` |
| 8 | Chấm điểm clip, sửa prompt, xếp lại cảnh yếu | `sw-review-video`, `sw-review-board` | `POST /videos/:id/review`, `PATCH /scenes/:id`, `POST .../scene-videos` với `force` |
| 9 | Viết và đọc lời dẫn; trích text overlay | `sw-gen-tts-template`, `sw-gen-narrator`, `sw-gen-text-overlays` | `POST /tts/templates`, `POST /videos/:id/narrate`, `PUT /videos/:id/text-overlays` |
| 10 | Dựng phim: cắt theo lời dẫn, trộn âm, overlay, crossfade, nhạc nền | `sw-concat-fit-narrator`, `sw-concat` | `POST /videos/:id/film` |
| 11 | Thumbnail, logo kênh, metadata SEO | `sw-thumbnail`, `sw-brand-logo`, `sw-youtube-seo` | `POST /projects/:id/thumbnail-jobs`, `POST /thumbnails/compose`, `POST /brand/video`, `POST /videos/:id/seo` |

`sw-pipeline` tự phát hiện trạng thái project và chạy các bước còn lại, mỗi lần một cổng.

**Dùng ảnh của bạn thay cho prompt.** Bước 4, 5 và 6 có thể bắt đầu từ ảnh bạn có sẵn. Trên
dashboard, mỗi thẻ entity (project → *Thực thể*) có nút **Tải ảnh lên** (ảnh thành ảnh tham chiếu)
và, với `character`/`creature` chưa có Flow character, nút **Tạo nhân vật từ ảnh**: chọn ảnh chân
dung (bắt buộc) và ảnh body (không bắt buộc); extension upload ảnh chân dung bằng nút **Upload** trên
trang New character của Flow và ảnh body vào ô **Body**, rồi đặt tên và gán giọng, không cần prompt
(`POST /projects/:id/files`, sau đó `POST /projects/:id/flow-characters` với `portrait_path` /
`body_path`). Nếu không có ảnh body, tick **để Flow vẽ body** sẽ hiện prompt body tự ghép từ ngoại
hình của entity để bạn sửa; nút "Create body" của Flow sẽ vẽ theo prompt đó (`views: ["body"]`,
`body_prompt`). Bảng chi tiết cảnh (project → *Pipeline* → chọn một cảnh) có nút **Tải ảnh cảnh lên**:
ảnh thành ảnh của cảnh, nên video `first_frame` của cảnh bắt đầu từ ảnh này
(`POST /projects/:id/uploads/file`).

**Chọn giọng.** Thẻ `character`/`creature` còn có nút **Chọn giọng**: danh sách giọng của Flow, lọc
theo giới tính, mỗi giọng có file mẫu của Flow để nghe; gõ một câu nhân vật nói (ngôn ngữ nào cũng
được) rồi bấm **Nghe … đọc câu này** để Flow đọc bằng giọng đó qua extension (job `voice`, không lưu
gì vào Flow); **Dùng giọng …** lưu thành `flow_voice` và `voice_style` của entity (`GET /flow-voices`,
`POST /projects/:id/flow-voices/preview`, `PATCH /entities/:id`). Nhân vật đã có Flow character vẫn giữ
giọng cũ cho đến khi được tạo lại.

**Thoại và lời dẫn.** Chỉ Flow khớp môi được: nhân vật nói trên hình thì lời thoại phải do model video
tạo, nên viết `@Tên says: ...` và dùng `Omni 1.2 Flash` để nhân vật nói bằng `flow_voice` của mình
(Veo 3.1 - Lite không giữ giọng). Lời dẫn từ OmniVoice hay TTS khác được trộn vào sau khi có video nên
không khớp được miệng: dùng cho cảnh B-roll, hành động, cảnh ngậm miệng. Cảnh thoại không đặt
`narrator_text`, để phim giữ nguyên độ dài và tiếng gốc của cảnh (chi tiết ở `skills/sw-gen-videos.md`).

### 3.1 Quy tắc phụ thuộc giữa các bước

- **Ảnh cảnh** `ROOT`/`INSERT` cần ảnh tham chiếu (hoặc Flow character) của các
  entity trong `character_names`; `CONTINUATION` cần ảnh cảnh cha **đã có trên Flow**.
- **Video** `first_frame` cần ảnh cảnh (sinh ra hoặc upload); `first_last`/`chain` cần thêm ảnh cảnh kế.
- **Phim cuối** cần clip cục bộ của **mọi** cảnh theo hướng đã chọn.
- Flow có thể đặt trùng tiêu đề (ảnh làm lại giữ tiêu đề theo prompt). Extension chọn ảnh mà
  Scenewright đã ghi nhận theo chính hình ảnh, nên trùng tiêu đề không sao. Chỉ ảnh không có media id
  bị trùng tiêu đề mới cần đổi tên trong Flow rồi `PATCH /flow-assets/:id`. Cảnh nối (chain) có ảnh
  đầu là một ảnh và ảnh cuối là bản sửa của nó vẫn chạy được: driver chọn từng phiên bản trước khi gắn.
- Pipeline không báo lỗi khi thiếu điều kiện: nó trả cảnh/entity đó trong
  `skipped[]` kèm `reason`. Luôn đọc `skipped`.

### 3.2 Chọn driver

| Driver | Khi nào | Cách chạy |
|---|---|---|
| `agent` (mặc định cho ảnh) | Nhiều ảnh độc lập | Một tin nhắn Flow Agent cho tối đa `batch_size` (≤ 10) ảnh, sau đó kiểm tra kết quả theo `verification` |
| `click` | Video, chỉnh sửa ảnh, upload, character, hoặc khi Agent làm sai | Extension điền composer và bấm Generate thật cho từng job |

Job trong batch mà Flow Agent bỏ sót hoặc làm sai được đánh lỗi và tự sinh bản
sao `click`.

## 4. Vòng đời một job

Định nghĩa giao thức: [`packages/shared/src/flow-job.ts`](../packages/shared/src/flow-job.ts);
điều phối: [`apps/server/src/queue/coordinator.ts`](../apps/server/src/queue/coordinator.ts).

### 4.1 Trạng thái

```mermaid
stateDiagram-v2
  [*] --> QUEUED: pipeline tạo job
  QUEUED --> CLAIMED: coordinator giao cho extension
  CLAIMED --> RUNNING: extension bắt đầu
  RUNNING --> SUCCEEDED: tải về xong (job.downloaded)
  RUNNING --> FAILED: job.failed / timeout
  QUEUED --> CANCELLED: POST /jobs/:id/cancel
  RUNNING --> CANCELLED: ngừng chờ job đang render
  FAILED --> QUEUED: reconcile (đã submit) — tìm lại trên Flow
  FAILED --> [*]: retry tạo job mới (retry_of)
```

### 4.2 Một job `click` qua WebSocket

```mermaid
sequenceDiagram
  participant S as Server (coordinator)
  participant E as Extension
  participant F as Tab Flow
  S->>E: job.assign (spec: prompt, model, ingredients, video...)
  E->>F: chuẩn bị: model, tỉ lệ, đính kèm, điền prompt
  E->>S: job.submit_intent (giá hiển thị, media đã có)
  Note over S: ghi submit_intent_at, kiểm tra trần credit
  S->>E: job.submit_decision {allowed}
  E->>F: click Generate thật
  E->>S: job.submitted {accepted}
  alt handoff (max_in_flight > 1, kind image/i2v/r2v/t2v)
    Note over S,E: tab được trả ngay, job vào in_flight
    S->>E: jobs.collect (định kỳ ~15 s)
    E->>F: quét lưới, khớp kết quả theo prompt
  else chạy tuần tự
    E->>F: theo dõi thẻ kết quả mới
  end
  E->>S: job.status {percent}
  E->>F: menu tải về (chrome.downloads)
  E->>S: job.downloaded {media, file_path}
  Note over S: chuyển file vào output, cập nhật scene/entity
```

Các bước chính:

1. **Dispatch.** Coordinator chỉ giao **một đơn vị việc** mỗi lúc: một job click,
   một batch Agent, hoặc một lượt collect. Giữa hai lần submit có khoảng nghỉ
   ngẫu nhiên `[min_delay_s, max_delay_s]`.
2. **Ý định submit.** Ngay trước cú click, extension gửi `job.submit_intent`. Server
   ghi `submit_intent_at` và kiểm tra `max_credits_per_job`/`max_credits_per_batch`
   (dùng giá Flow hiển thị, hoặc `credit_cost_estimates`; giá không rõ thì từ chối).
3. **Cuốn chiếu (pipelining).** Với `max_in_flight` > 1, job `image`/`i2v`/`r2v`/`t2v`
   trả tab ngay khi Flow nhận lệnh; tối đa `max_in_flight` job cùng một project
   render song song. Các lượt **collect** quét lưới, khớp kết quả mới với job đang
   chờ theo prompt (kết quả có thể xong không theo thứ tự gửi) và tải về. Mọi loại
   việc khác chạy một mình khi không còn gì đang render.
4. **Tải về.** Extension dùng menu tải của Flow và `chrome.downloads`; chỉ báo file
   nằm trong `download_roots`. Server chuyển file vào thư mục output của project
   và cập nhật slot media tương ứng (`*_url`, `*_media_id`, `*_status`).

### 4.3 Khi có sự cố

| Tình huống | Hệ thống làm gì | Người dùng làm gì |
|---|---|---|
| Tab Flow bị đóng/reload/điều hướng | Extension gửi `work.lost`. Việc chưa có ý định submit quay lại hàng đợi; việc đã có thì chỉ được **đối soát** | Mở lại tab project |
| Mất kết nối extension giữa chừng | Lease hết hạn; job đã submit được giao lại dạng `job.reconcile` | Không cần làm gì |
| Extension giữ job nhưng không có tiến độ nào (không tab Flow nào nhận việc) | Sau thời gian chờ của driver cộng 5 phút, job được nhả ra. Extension tự xử lý trước: tải lại tab Flow ngay, sau 45 giây nếu vẫn chưa tab nào nhận việc thì tải lại thêm hai lần, rồi mở một tab mới cho project. Job chưa submit mà kẹt tới lần nhận thứ 3 sẽ chuyển `FAILED` với `TIMEOUT` | Không cần làm gì trong lúc nó tự xử lý. Chỉ khi badge báo không với tới được tab Flow: tải lại tab project (đã đăng nhập), rồi `POST /jobs/:id/retry` |
| Việc đang chờ tab Flow | Extension báo lý do (`work.waiting`): server ghi log và hiện `waiting for the Flow tab: <lý do>` trong `progress_message` của job (không có tab của project, tab đang tải, tab chưa có extension, hoặc một bước tự gỡ kẹt) | Xem `GET /jobs/:id`; chỉ cần làm gì khi lý do là `no Flow tab shows …` (mở project) hoặc `recovery exhausted` (tải lại tab). Danh sách lý do: [ai-api-guide.md](ai-api-guide.md#4-what-the-server-and-extension-do-for-you) |
| Flow hiện "unusual activity", captcha, cảnh báo extension, lỗi Agent | Gửi `warning` → **cả hàng đợi dừng** (`pause.reason`) | Xử lý trên Flow rồi `POST /queue/resume {"confirm": true}` |
| Job thất bại | Đánh `FAILED` với `error_code`. **Không tự retry** | `POST /jobs/:id/retry` hoặc `/reconcile` |
| Có bản build extension mới trên đĩa | Khi hàng đợi rảnh, server gửi `extension.reload` | — |

Chẩn đoán: `/sw-doctor`, `scenewright selfcheck` (kiểm tra mọi control Flow bằng
đọc DOM, không click), và [bảng mã lỗi job](api-reference-post-production.vi.md#17-bảng-mã-lỗi-job).

## 5. Bảo mật cục bộ

- Server chỉ nghe `127.0.0.1` và từ chối `Host` lạ (chống DNS rebinding).
- Lệnh ghi từ trình duyệt phải cùng origin (dashboard) hoặc từ origin được bật rõ ràng.
- Chỉ extension Chrome mới mở được WebSocket hàng đợi và gửi kết quả self-check, mỗi lúc
  một extension. Extension tự pair khi kết nối; extension thứ hai bị từ chối và được báo
  là `extension_conflict` trong `GET /queue`. Muốn pin một id và từ chối mọi extension khác,
  dùng `scenewright pair-extension <id>` hoặc `SCENEWRIGHT_EXTENSION_ID=<id>`.
- `output_path` của publishing phải nằm trong thư mục output, không được bắt đầu bằng `-`.

## 6. Dữ liệu và thư mục

| Đường dẫn | Nội dung | Biến môi trường |
|---|---|---|
| `~/.scenewright/` | Thư mục gốc dữ liệu người dùng | `SCENEWRIGHT_HOME` |
| `~/.scenewright/scenewright.db` | SQLite (migration ở [`apps/server/src/db/migrations`](../apps/server/src/db/migrations)) | `SCENEWRIGHT_DB` |
| `~/.scenewright/output/<slug>_<id8>/` | Ảnh, clip, narration, phim cuối, `youtube_seo.json`. File cảnh dạng `scene_NNN_<id>.<ext>` | `SCENEWRIGHT_OUTPUT_DIR` |
| `~/.scenewright/tts-templates/` | Template giọng | — |
| `~/.scenewright/youtube/channels/<channel>/` | Icon, intro/outro, `channel_rules.json` | — |
| `~/.scenewright/backups/` | Bản sao lưu | — |

Các biến khác: `SCENEWRIGHT_PORT`, `LOG_LEVEL`, `FFMPEG_BIN`, `FFPROBE_BIN`,
`TTS_PYTHON_BIN`, `TTS_MODEL`, `TTS_DEVICE`, `TTS_SAMPLE_RATE`, `WHISPER_MODEL`,
`REVIEW_CLI_TIMEOUT_S`, `REVIEW_FPS_LIGHT`, `REVIEW_FPS_DEEP`,
`SCENEWRIGHT_DASHBOARD_DIR`, `SCENEWRIGHT_DASHBOARD_DEV`,
`SCENEWRIGHT_DASHBOARD_ORIGINS`, `SCENEWRIGHT_EXTENSION_ID`,
`SCENEWRIGHT_EXTENSION_DIST`. Nguồn: [`apps/server/src/config/paths.ts`](../apps/server/src/config/paths.ts)
và nơi mỗi biến được đọc trong `apps/server/src`.

## 7. Quy trình phát triển

### 7.1 Lệnh

Monorepo pnpm (Node ≥ 22). Lệnh gốc trong [`package.json`](../package.json):

```bash
pnpm install
pnpm build        # build mọi package (shared trước)
pnpm test         # vitest toàn bộ
pnpm lint
pnpm typecheck
```

Theo từng app:

```bash
pnpm --filter @scenewright/server build && pnpm --filter @scenewright/server start   # server :8787
pnpm --filter @scenewright/extension build      # ra apps/extension/dist, có quét ràng buộc
pnpm --filter @scenewright/dashboard build      # ra apps/dashboard/dist, server phục vụ ở /dashboard/
SCENEWRIGHT_DASHBOARD_DEV=1 pnpm --filter @scenewright/server start   # cho phép Vite dev :5173
pnpm --filter @scenewright/dashboard dev
```

Nạp extension: `chrome://extensions` → bật Developer mode → *Load unpacked* →
chọn `apps/extension/dist`. Extension tự pair khi kết nối.

### 7.2 Quy ước

- **Nhánh:** làm việc trên nhánh tính năng tách từ `develop`; PR vào `develop`,
  `main` là nhánh phát hành.
- **Commit:** Conventional Commits (`feat:`, `fix:`, `docs:`...), không nhắc mã
  plan/phase trong code hay commit.
- **Kế hoạch:** việc lớn có plan trong `plans/<YYMMDD-HHMM>-<slug>/` (`plan.md` +
  các phase); báo cáo ở `plans/reports/`, nhật ký ở `plans/journals/`.
  `plans/` nằm trong `.gitignore`: kế hoạch chỉ lưu trên máy người phát triển.
- **Hợp đồng chung:** đổi schema trong `packages/shared` trước, rồi server và
  extension. Thêm route mới: tạo file trong `apps/server/src/routes/` và thêm một
  dòng vào `routes/index.ts`.
- **Skill:** [`apps/server/test/skills.test.ts`](../apps/server/test/skills.test.ts)
  kiểm tra mọi route mà một skill nhắc tới đều được server đăng ký — cập nhật
  skill khi đổi route.
- **Chạy thật:** thay đổi driver extension cần một lượt chạy thật trên Flow và
  ghi log vào `plans/reports/` trên máy trước khi coi là xong.

### 7.3 Kiểm thử

| Phạm vi | Vị trí |
|---|---|
| Server (route, coordinator, pipeline, hậu kỳ) | `apps/server/test/` |
| Extension (driver, DOM Flow với happy-dom) | `apps/extension/test/` |
| Dashboard | `apps/dashboard/test/` |
| Schema chung | `packages/shared/test/` |

Chạy test hẹp trước (`pnpm --filter <package> test`), rồi `pnpm test` khi đổi
hợp đồng chung.

## 8. Những gì cố ý không có

- Gọi trực tiếp Flow, hay "refresh" URL media.
- Upscale video (Flow UI không có → `422`).
- Sinh nhạc và upload YouTube: phim nhận file nhạc có sẵn; người dùng tự upload
  phim, SEO và thumbnail trong YouTube Studio.
- Tự động retry hay tự resume sau cảnh báo.
