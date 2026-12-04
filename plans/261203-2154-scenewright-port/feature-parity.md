# Bảng đối chiếu tính năng Flow Kit sang Scenewright

Cột "Cách làm mới" cho biết tính năng được chuyển thế nào. "UI" nghĩa là extension
thao tác trên giao diện Flow. "Chuyển thẳng" nghĩa là không dính tới Flow, chỉ viết
lại bằng TypeScript.

## Quản lý dữ liệu (không dính Flow)

| Flow Kit | Nguồn | Cách làm mới | Phase |
|---|---|---|---|
| Project, entity (nhân vật, địa điểm, đạo cụ), liên kết M:N | `agent/api/projects.py`, `characters.py`, `db/schema.py` | Chuyển thẳng | 01 |
| Video, scene, chuỗi ROOT/CONTINUATION, hai hướng khung hình | `agent/api/videos.py`, `scenes.py`, `sdk/models/scene.py` | Chuyển thẳng | 01 |
| Material (13 phong cách) và dựng `image_prompt` | `agent/materials.py`, `_build_character_profile` | Chuyển thẳng; sửa lỗi dấu chấm đôi và chèn mô tả "da, mắt" vào đồ vật | 01 |
| Active project | `agent/api/active_project.py` | Chuyển thẳng | 01 |
| Danh sách model | `agent/models.json`, `api/models.py` | Chuyển thẳng, ánh xạ sang tên model hiển thị trên UI | 01 |

## Tạo media qua Flow

| Flow Kit | Nguồn | Cách làm mới | Phase |
|---|---|---|---|
| Tạo Flow project | `flow_client.create_project` | UI: bấm "New project", đọc uuid từ URL | 02 |
| Tạo ảnh (kèm ảnh tham chiếu) | `ogiZ0b`, `generate_images` | UI: chế độ ảnh, gắn ảnh tham chiếu từ thư viện project, bấm Tạo | 02, 04 |
| Sửa ảnh (scene CONTINUATION) | `edit-image` | UI: chọn ảnh gốc, nhập yêu cầu sửa | 04 |
| Upload ảnh | `maseQ`, `/fk-upload-image` | UI: nút upload của Flow, extension đưa file qua hộp chọn file | 04 |
| Xuất ảnh, upscale ảnh | `export-image`, `upscale-image` | UI nếu Flow có nút tương ứng | 04 |
| Tạo video i2v (Veo) | `eb1hJf`, `generate_video` | UI | 05 |
| Omni: khung đầu, khung đầu và cuối, tham chiếu, text | `omni_flash.py` | UI; dựa trên `examples/flow_ui_assistant/browser.js` | 05 |
| Nối cảnh Veo, r2v, upscale video | Chưa làm được ở Flow Kit | UI nếu giao diện có; nếu không thì ghi là không hỗ trợ | 05 |
| Theo dõi tiến độ, lấy URL đã ký | `jwpduf`, `Zzl0ze`, `as29s` | UI: đọc thẻ kết quả, tải file về máy; lưu file cục bộ thay vì URL hết hạn | 03 |
| Làm mới URL hết hạn | `/fk-refresh-urls` | Bỏ: file đã lưu cục bộ | — |
| Tạm dừng khi bị cảnh báo | `flow_generation_hold.json` | Giữ: dừng hàng đợi, chờ người dùng xác nhận | 03 |
| Xem credit | `/api/flow/credits` | UI: đọc số credit hiển thị | 03 |

## Tính năng có sẵn của Flow dùng được

| Tính năng Flow | Thay cho | Ghi chú |
|---|---|---|
| Flow Agent | Gửi từng request ảnh | Driver `agent`, phase 03b |
| Characters, Scenes (thanh bên) | Một phần quản lý entity, scene | Chưa khảo sát |
| Storyboard Studio | Một phần `/fk-create-project` | Chưa khảo sát |
| Transition Machine | `/fk-gen-chain-videos` | Chưa khảo sát |
| Stringout Creator | `/fk-concat` | Chưa khảo sát; ffmpeg cục bộ vẫn giữ |

## Provider khác

| Flow Kit | Nguồn | Cách làm mới | Phase |
|---|---|---|---|
| Provider `assistant` và worker | `sdk/services/assistant_provider.py`, `worker/assistant_worker.py`, `api/provider_jobs.py` | Chuyển thẳng; đây chính là cơ chế giao job cho extension | 03 |
| Provider `muse2api` | `services/muse2api_client.py` | **Không chuyển**: nó biến một web app thành API dùng nhóm tài khoản, trái ràng buộc "không xoay vòng tài khoản" | — |
| Đổi CLI AI theo vai trò (claude, agy, codex) | `services/cli_providers.py`, `/fk-change-provider` | Chuyển thẳng | 06 |

## Hậu kỳ và xuất bản

| Flow Kit | Nguồn | Cách làm mới | Phase |
|---|---|---|---|
| Ghép video, ghép theo độ dài thuyết minh | `services/post_process.py`, `/fk-concat*` | Chuyển thẳng (ffmpeg) | 06 |
| Thuyết minh TTS, mẫu giọng, nhập giọng | `services/tts.py` (OmniVoice, Python 3.10) | Gọi OmniVoice qua tiến trình con như cũ | 06 |
| Nhạc Suno | `services/suno.py`, `api/music.py` | **Bỏ** (04/12, theo yêu cầu): không tạo nhạc. Phim nhận một file nhạc có sẵn (`music.path`) | 06 |
| Chữ trên video, phụ đề | `/fk-gen-text-overlays`, `scripts/generate_subtitles.py` | Chuyển thẳng | 06 |
| Review video bằng AI | `services/video_reviewer.py`, `api/reviews.py` | Chuyển thẳng | 06 |
| Review board | `tools/review_board.html`, `review_server.py` | Gộp vào dashboard | 08 |
| Thumbnail, logo kênh | `/fk-thumbnail`, `/fk-brand-logo` | Thumbnail tạo qua UI như ảnh thường; logo chuyển thẳng | 07 |
| SEO và upload YouTube | `youtube/`, `/fk-youtube-*` | SEO chuyển thẳng. **Bỏ upload** (04/12, theo yêu cầu): không OAuth, không lên lịch; người dùng tự upload trong YouTube Studio | 07 |

## Skill, công cụ

| Flow Kit | Cách làm mới | Phase |
|---|---|---|
| 43 skill `fk-*` | Đổi thành `sw-*`, cập nhật đường dẫn API và bỏ phần nói về RPC | 08 |
| `/fk-doctor` | Viết lại bảng lỗi cho cách làm qua UI | 08 |
| `/fk-fix-uuids` | Giữ nếu mã media vẫn có thể sai định dạng | 08 |
| Dashboard React, statusline | Chuyển vào `apps/dashboard` | 08 |
| Script lẻ trong `scripts/` | Chỉ giữ cái còn dùng; phần lớn là script gỡ lỗi một lần | 09 |
