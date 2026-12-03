# Phase 04: Tạo ảnh

## Mục tiêu
Tương đương `/fk-gen-refs`, `/fk-gen-images`, `/fk-upload-image` qua giao diện Flow.

## Hai chế độ gửi lệnh tạo (người dùng chọn trong cấu hình)

| Chế độ | Cách làm | Dùng khi |
|---|---|---|
| `agent` (mặc định) | Soạn một tin nhắn chứa toàn bộ prompt, cài đặt và tên ảnh tham chiếu, gửi Flow Agent bằng một cú bấm thật | Tạo theo lô |
| `click` | Extension chỉnh cài đặt, dán prompt, gắn ingredient, bấm Tạo qua `chrome.debugger` cho từng job | Tạo lại ảnh lỗi, hoặc cần kiểm soát chi tiết từng ảnh |

Sau mỗi lô ở chế độ `agent`, kiểm tra từng ảnh. Mức kiểm tra là một tùy chọn:
- `text` (mặc định): đối chiếu prompt nguyên văn, số ảnh tham chiếu, kích thước ảnh. Khoảng 2 giây mỗi ảnh.
- `text+vision`: thêm bước AI so nhân vật với ảnh tham chiếu.
- `off`: không kiểm tra.

Ảnh không khớp được tạo lại riêng bằng chế độ `click`. Driver `agent` mô tả ở [phase 03b](phase-03b-flow-agent-driver.md).

## Việc cần làm
1. Ảnh tham chiếu cho entity: khung dọc cho nhân vật và đạo cụ, khung ngang cho địa điểm, như Flow Kit.
2. Ảnh scene ROOT: gắn ảnh tham chiếu của các entity trong `character_names` từ thư viện project trên giao diện.
3. Scene CONTINUATION: dùng chức năng sửa ảnh trên giao diện với ảnh của scene cha.
4. Upload ảnh từ máy qua nút upload của Flow.
5. Ánh xạ giữa entity hoặc scene và tài sản trong project Flow, lưu trong DB: mã media UUID (từ URL `/edit/<uuid>`) và tiêu đề Flow tự đặt. Flow Agent tìm ảnh tham chiếu theo tiêu đề, nên tiêu đề ảnh tham chiếu phải duy nhất trong project.
6. Xử lý lỗi `UNSAFE_GENERATION` và `MINOR_INPUT_IMAGE` theo hướng dẫn hiện có của skill (sửa prompt), không thử lại mù quáng.

## Tiêu chí hoàn thành
Project mẫu 2 scene, 2 nhân vật có đủ ảnh tham chiếu và ảnh scene; nhân vật trông nhất quán giữa hai scene.
