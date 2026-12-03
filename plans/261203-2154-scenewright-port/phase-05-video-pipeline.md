# Phase 05: Tạo video

## Mục tiêu
Tương đương `/fk-gen-videos`, `/fk-gen-chain-videos`, `/fk-insert-scene`.

## Việc cần làm
1. Chuyển `examples/flow_ui_assistant/browser.js` thành module trong extension, đổi bộ chọn từ giao diện tiếng Trung sang ngôn ngữ người dùng chọn.
2. Video i2v từ ảnh scene; Omni khung đầu, khung đầu và cuối, tham chiếu, text.
3. Nối cảnh dùng `transition_prompt` khi giao diện hỗ trợ khung đầu và cuối.
4. Kiểm tra file tải về bằng ffprobe và giải mã đầy đủ như `worker.py` (`stage_mp4`).
5. Tính năng giao diện không có (upscale video, r2v của Veo) ghi rõ là không hỗ trợ.
6. Thử video qua Flow Agent trước khi viết code (chưa kiểm chứng; có thể tốn credit):
   độ dài, model, khung đầu và cuối, có giữ nguyên prompt không. Nếu đạt thì dùng
   driver `agent` cho video như ảnh; nếu không thì chỉ dùng driver `click`.
7. Cân nhắc các công cụ có sẵn của Flow thay cho code tự viết: Transition Machine
   (chuyển cảnh), Stringout Creator (ghép clip).

## Tiêu chí hoàn thành
Cả 2 scene của project mẫu có video đúng độ dài và kích thước, gắn đúng vào scene.
