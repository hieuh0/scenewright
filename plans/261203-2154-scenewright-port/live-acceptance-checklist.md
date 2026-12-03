# Checklist nghiệm thu live (cần người theo dõi)

Mọi mục dưới đây đã có code và test offline trên `main`. Mỗi mục chỉ được tính là
xong khi chạy thật trên Flow (hoặc Suno, YouTube) với người theo dõi, đúng ràng buộc 6
và 7 của [plan](plan.md). Chi tiết kỹ thuật nằm ở các báo cáo trong `plans/reports/`.

## Chuẩn bị

- [ ] `pnpm install && pnpm -r build`, chạy server: `node apps/server/dist/index.js`
      (cổng `SCENEWRIGHT_PORT`, mặc định 8787).
- [ ] Nạp `apps/extension/dist` dạng unpacked trong Chrome. Chrome chấp nhận
      extension, badge và thông báo hoạt động.
- [ ] Ghép cặp extension: mở `chrome://extensions`, bật Developer mode, chép ID của
      Scenewright, rồi chạy `scenewright pair-extension <id>` (hoặc khởi động server
      với `SCENEWRIGHT_EXTENSION_ID=<id>`). `GET /queue` phải báo
      `extension_connected: true`. Nạp extension từ thư mục khác thì ID đổi và phải
      ghép lại.
- [ ] Request có `Host: evil.example:8787` bị từ chối với mã 421. Nếu chạy dashboard
      bằng Vite dev, khởi động API với `SCENEWRIGHT_DASHBOARD_DEV=1`.
- [ ] File Flow tải về khớp bộ lọc tải xuống (gốc Flow, `blob:` của Flow,
      `storage.googleapis.com`, `*.googleusercontent.com`, `labs.google`, hoặc referrer
      là Flow). Nếu không khớp, job báo không tìm thấy file; sửa
      `apps/extension/src/background/downloads.ts`.
- [ ] Ngoài trần credit mỗi job, trần cả lô `max_credits_per_batch` (mặc định 500)
      phù hợp với tài khoản.
- [ ] Captcha chỉ hiện trong iframe reCAPTCHA (không có chữ trên trang chính) có được
      phát hiện không. Nếu không, ghi lại để quyết cách phát hiện mà vẫn giữ ràng
      buộc 2.
- [ ] Khai giá credit ước tính cho từng model qua `PATCH /queue/config`
      (`credit_cost_estimates`). Chưa khai thì mọi lệnh tạo bị chặn với
      `CREDIT_COST_UNKNOWN`. Đây là chủ ý, do ràng buộc 7.
- [ ] `scenewright selfcheck` với tab Flow đang mở, rồi lặp lại khi mở bảng
      settings và khi mở Flow Agent. Mọi nút cần dùng báo `found`.
- [ ] Server nhận kết quả selfcheck, tức Chrome có gửi header
      `Origin: chrome-extension://<id>` trong POST trả kết quả.
- [ ] Hàng đợi không tự dừng ngay khi mở Flow. Nếu dừng vì mẫu `captcha` khớp với
      dòng chữ "protected by reCAPTCHA" cố định trên trang, cần thu hẹp mẫu trong
      `apps/extension/src/flow/labels.ts`.

## Phase 03: hàng đợi và driver `click`

- [ ] Driver `click` tạo 3 ảnh cách nhau vài phút, khi thanh thông báo debug đang
      hiện, không có cảnh báo.
- [ ] Tắt extension giữa lúc job đang chạy rồi bật lại: job được đối soát trên lưới
      thật và không bị tạo trùng.

## Phase 03b: driver `agent`

- [ ] Một lô 10 ảnh scene của project mẫu (2 nhân vật) được gửi bằng một lần nhấn
      Enter. Đối chiếu đạt 10/10, file nằm trong thư mục output, mỗi scene có
      mã media.
- [ ] Bỏ một prompt khỏi lô: ảnh thiếu được phát hiện và tạo lại bằng `click`.
- [ ] Ghi lại cách Flow Agent phản ứng khi một prompt trong lô bị
      `UNSAFE_GENERATION`.

## Phase 04: ảnh

- [ ] Project mẫu 2 scene, 2 nhân vật có đủ ảnh tham chiếu và ảnh scene, và nhân vật
      trông nhất quán giữa hai scene.
- [ ] Một lần sửa ảnh CONTINUATION và một lần upload ảnh từ máy.

## Phase 05: video

- [ ] Cả 2 scene mẫu có video đúng độ dài và kích thước, gắn đúng vào scene.
- [ ] Thử từng chế độ: i2v (Veo), Omni khung đầu và cuối nối bằng
      `transition_prompt`, Omni tham chiếu, Omni text.
- [ ] Xác nhận dung sai độ dài ±0,25 giây phù hợp với file Flow trả về.
- [ ] (Tùy chọn, tốn credit) Thử tạo video qua Flow Agent, để quyết định có cho
      video dùng driver `agent` hay không.

## Nhãn giao diện chưa quan sát trong bản thử

Kiểm bằng `scenewright selfcheck` hoặc trong lần chạy thật, rồi sửa
`apps/extension/src/flow/labels.ts` nếu sai:

- [ ] Ô khung "Start" và "End".
- [ ] Tiêu đề hộp chọn tài sản và nút "Add to prompt".
- [ ] Nút "Clear prompt".
- [ ] Mục upload trong menu.
- [ ] Tùy chọn tải video ("Original size").
- [ ] Câu báo lỗi trên thẻ kết quả.
- [ ] Câu Flow Agent dùng để báo xong và báo lỗi.
- [ ] Chữ hiển thị giá credit, nếu có.
- [ ] Phần tử tiêu đề trên trang chi tiết.
- [ ] Ô soạn prompt và nút Generate trên trang `/edit/<uuid>`.
- [ ] Tên model khác ngoài "Nano Banana 2.1" và "Omni 1.2 Flash", và các tùy chọn
      độ dài video của Veo.
- [ ] Bấm bằng script có hoạt động với menu Download, hộp chọn tài sản và ô upload
      không. Nếu không, chuyển các cú bấm đó sang cú bấm qua debugger.

## Hành vi Flow cần xác nhận cho ràng buộc 7

- [ ] Nút "Clear prompt" có gỡ luôn ingredient và khung đầu, khung cuối đã gắn không.
      Nếu không, một job bị huỷ giữa chừng có thể để lại ảnh tham chiếu trong ô soạn
      và job sau sẽ gửi kèm. Khi đó cần thêm bước gỡ ingredient trước mỗi job trong
      `apps/extension/src/flow/flow-page.ts`.
- [ ] URL tải file của Flow có chứa mã media không. Nếu có, nên khớp file tải về theo
      mã media để job sau không nhận nhầm file của job vừa bị huỷ.

## Phase 06: hậu kỳ

- [ ] OmniVoice TTS: cài Python 3.10 cùng `omnivoice`, `torch`, `torchaudio`
      (thêm `faster-whisper` nếu nhập giọng với `transcribe: true`), hoặc đặt
      `TTS_PYTHON_BIN`. Rồi thử `POST /tts/templates` và `POST /videos/:id/narrate`.
- [ ] Suno (tốn credit Suno): đặt `SUNO_API_KEY`, rồi thử `POST /music/generate`
      và `POST /music/tasks/:id/download`.
- [ ] Review bằng AI qua từng CLI định dùng (claude, agy, codex):
      `POST /videos/:id/review`.

## Phase 07: xuất bản

- [ ] Đặt `client_secrets.json` (OAuth Desktop) vào
      `~/.scenewright/youtube/channels/<channel>/`, chạy
      `scenewright youtube-auth <channel>`, rồi upload một video ở chế độ riêng tư,
      có tiêu đề, mô tả, tag và thumbnail.

## Phase 08: toàn quy trình

- [ ] Chạy `sw-pipeline` cho project mẫu từ đầu tới cuối chỉ bằng skill. Suốt quá
      trình không có cảnh báo "unusual activity".
- [ ] Mở dashboard ở `/dashboard/` trên trình duyệt thật: các trang hiển thị đúng,
      banner tạm dừng và nút Resume hoạt động.
