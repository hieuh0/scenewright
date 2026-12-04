# Nhật ký nghiệm thu live trên Flow (04/12/2026)

Checklist: [live-acceptance-checklist.md](../261203-2154-scenewright-port/live-acceptance-checklist.md).
Server: `node apps/server/dist/index.js`, cổng 8787, database mới `~/.scenewright/scenewright.db`.
Chrome Profile 6, extension nạp unpacked từ `apps/extension/dist`.

## Chuẩn bị

| Giờ | Bước | Kết quả |
|---|---|---|
| 08:28 | Khởi động server | **Lỗi, đã sửa.** `dist/db/migrations` còn file migration cũ (003-flowkit-import, 004/005 trước khi đánh số lại), server từ chối chạy vì trùng số. Sửa: build xoá `dist` trước (commit `f329f0d`). Chạy lại: `GET /health` ok |
| 08:33 | Ghép cặp extension | Server thấy một ID chưa xác minh `jmjokcmedeiaijdefmocblefkbeldaaa`. Đối chiếu với cấu hình Chrome (Profile 6): đúng extension nạp từ `apps/extension/dist`. Đã chạy `scenewright pair-extension jmjokcmedeiaijdefmocblefkbeldaaa` |
| 08:35 | Extension kết nối lại sau khi ghép | **Lỗi, đã sửa.** Extension không kết nối lại: sau vài lần bị từ chối, Chrome dừng service worker MV3 nên hẹn giờ kết nối lại không bao giờ chạy. Sửa: tab Flow gửi tin `wake` mỗi 25 giây, service worker khởi động lại và kết nối (commit `51f9aa1`). Cần nạp lại extension để có bản sửa |
| 08:37 | Extension kết nối (sau khi nạp lại) | `extension_connected: true` |
| 08:37 | `scenewright selfcheck` lần 1 | "The Flow tab cannot be reached; reload it". Tab Flow mở trước khi nạp lại extension nên còn content script cũ. Đây là hành vi đã biết của Chrome; thông báo lỗi chỉ đúng cách sửa. Cần tải lại tab Flow |
| 08:39 | Selfcheck sau khi tải lại tab Flow | Vẫn "cannot be reached". `dist/content.js` nạp được trong happy-dom (đăng ký listener, gửi `content-ready`), nên script không lỗi lúc tải. Giả thuyết: có nhiều tab Flow (nhiều cửa sổ), selfcheck chọn tab active của một cửa sổ khác còn content script cũ. Đã dừng vòng thử lại để tránh mở thêm tab |
| 08:43 | Selfcheck sau khi chỉ giữ một tab Flow | **Đạt.** Tab `flow.google.com/project/72da1ed2-…`, không có cảnh báo. Ô soạn prompt, Start generation, Settings trigger, Flow Agent, Add ingredients, Add media menu, More options: `found`. Các nút trong bảng settings, panel Agent, khung Start/End, menu Download: `not_shown` (selfcheck không mở bảng). Xác nhận giả thuyết: có nhiều tab Flow thì selfcheck có thể hỏi nhầm tab cũ (việc cần sửa, ghi ở cuối) |
| 08:46 | Cấu hình | `credit_cost_estimates`: ảnh Nano Banana 0 (miễn phí, theo người dùng), `Veo 3.1 - Lite` 10, `Omni 1.2 Flash` 24 (mức cao nhất người dùng nêu: 12 đến 24 tùy độ dài). Model mặc định: Nano Banana 2.1, Omni 1.2 Flash |
| 08:47 | Tạo project mẫu qua API | Project "Lighthouse Fox" (`e92c309e`), material `3d_pixar`: Mai (nhân vật), Bim (con cáo), Old Lighthouse (địa điểm). Video dọc `d4e5afcc`, 2 scene ROOT. Liên kết project Flow `72da1ed2-…` (project người dùng mở sẵn) |

## Phase 03b và 04: ảnh tham chiếu (driver `agent`)

| Giờ | Bước | Kết quả |
|---|---|---|
| 08:44 | Lô 3 ảnh tham chiếu bằng `agent` (Nano Banana 2.1) | **Lỗi.** Cả 3 job `PREPARE_FAILED: Prompt box: expected 1 match, found 0` ngay khi chuẩn bị (chưa gửi gì lên Flow, không tốn credit). Selfcheck lúc đó: `agent_panel_open: true`, nhưng `composerTextbox`, `settingsTrigger`, `agentPanelMarker` đều `missing`. Khi bật Flow Agent, ô soạn prompt không còn tên "What do you want to create?" như lúc thử ngày 03/12. Để đọc tên thật thay vì đoán, đã thêm vào selfcheck danh sách chỉ đọc gồm các ô nhập và tên nút đang hiển thị (`inventory`). Khởi động lại server, cần nạp lại extension và tab Flow |
| 08:50 | Selfcheck có `inventory`, panel Flow Agent mở | Ô nhập khi bật Agent: `div[role=textbox]` tên **"Describe your goal"**. Nút settings đổi thành **"Agent settings"**; "Open session history" không còn. Panel vẫn được nhận ra nhờ trạng thái nút Flow Agent. Sửa: nhãn ô prompt nhận cả "Describe your goal"; selfcheck không đòi Settings trigger khi Agent bật, mốc panel Agent thành tùy chọn; danh sách `inventory` bỏ nút tài khoản Google để không lưu tên người dùng. Cần nạp lại extension và tab Flow |
| 08:49 | Chạy lại 3 ảnh tham chiếu (`agent`) sau khi sửa nhãn | **Lần gửi thật đầu tiên.** Lô của Mai: extension gõ tin nhắn vào "Describe your goal", server ghi ý định gửi (08:49:44), extension nhấn Enter. Ngay sau đó Flow đổi tên ô nhập thành **"What’s next?"** (dấu nháy cong), extension không thấy ô nên báo `DOWNLOAD_FAILED`. Hai lô sau (Bim, hải đăng) `PREPARE_FAILED` vì cùng lý do. Selfcheck 08:53: chưa có ảnh nào trên lưới (`result_count: 0`). Sửa: nhãn ô prompt nhận thêm "What’s next?"; lỗi "không tìm thấy" giờ kèm tên các phần tử đang hiển thị. Không có cảnh báo Flow |
| 08:50 | Ghép lô | Lần đầu (08:44) Mai và Bim đi chung một lô (cùng 9:16), hải đăng (16:9) lô riêng: đúng thiết kế. Lần chạy lại tách 3 lô vì job thứ nhất được nhận trước khi hai job sau vào hàng đợi |
| 08:56 | Người dùng xác nhận trên Flow | Flow Agent **đã tạo ảnh Mai** (áo mưa vàng) từ tin nhắn 08:49. Gửi lô bằng Flow Agent hoạt động thật. Không tạo lại ảnh này |
| 08:57 | Selfcheck: lưới kết quả | `result_count: 0` dù đã có ảnh. Project chỉ có 3 link (`/project/<id>`, `/tools`, `/trash`), trang có 24 ảnh: thẻ kết quả không còn là link `/edit/<uuid>` (giao diện Flow mới có thanh bên All media, Images, Videos, Characters, Scenes). Extension chưa nhận diện và tải được kết quả. Đã thêm vào selfcheck mô tả thẻ ảnh (nguồn ảnh đã che token, alt, phần tử cha) để sửa cách nhận diện |
| 09:00 | Selfcheck: thẻ kết quả | Mỗi kết quả là `flow-grid-tile-container role="group" aria-label="<tiêu đề Flow>"` (ảnh Mai: "Girl in yellow raincoat"); ảnh nguồn `flow.google.com/asb/<token>`; không có link và không thấy mã media. Project Flow `72da1ed2` là project cũ, có sẵn khoảng 20 ảnh (Pip, Captain Mira…). Driver dựa trên mã media từ link `/edit/<uuid>` nên cần làm lại phần nhận diện kết quả. Đã thêm vào selfcheck sơ đồ thẻ (chỉ tên thẻ và thuộc tính) để thiết kế lại |
| 09:05 | Sơ đồ thẻ kết quả | Ảnh trong ô mang mã media ở `img[data-media-id]` (ảnh Mai: `8a9ad19e-7e29-45b1-b6df-ae81f8e15f70`); `aria-label` của `flow-grid-tile-container` là tiêu đề Flow. Sửa: đọc kết quả từ `data-media-id` (giữ cách cũ qua link `/edit/`), mở kết quả bằng ảnh trong ô, thẻ của kết quả là ô lưới; thêm test (146 test đạt) |
| 09:06 | Ảnh Mai đã gửi | Server không có cách đối soát lại một job đã gửi nhưng báo lỗi sau đó (`DOWNLOAD_FAILED`): chỉ có thể tạo lại. Với ảnh (miễn phí) chạy lại cả 3 ảnh tham chiếu và chấp nhận Flow có thêm một ảnh Mai. Việc cần sửa: `POST /jobs/:id/retry` cho job đã ghi ý định gửi phải đối soát thay vì gửi lại |
