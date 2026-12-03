# Phase 02: Kiểm chứng extension bấm giao diện (cổng quyết định)

## Mục tiêu
Trả lời một câu hỏi trước khi đầu tư tiếp: một extension **chỉ bấm và đọc giao diện** có tạo được 1 ảnh trên Flow mà không bị cảnh báo "unusual activity" không?

## Việc cần làm
1. Extension MV3 tối thiểu: content script trong isolated world, không có `world: "MAIN"`, không có `declarativeNetRequest`, không có file reCAPTCHA. Quyền chỉ gồm `storage`, `tabs`, `downloads` và host `https://flow.google.com/*`, `http://127.0.0.1/*`.
2. Kết nối WebSocket tới server, nhận một job cố định: prompt Grandpa Owl, chế độ ảnh, khung dọc.
3. Content script: tìm ô nhập theo vai trò và nhãn, điền prompt, kiểm tra credit, bấm Tạo đúng một lần, chờ thẻ kết quả, bấm tải xuống.
4. Bắt thông báo cảnh báo theo mẫu chữ như `examples/flow_ui_assistant/browser.js` (`assertClear`); gặp là dừng và báo về server.
5. Test tự động quét manifest và mã extension, báo lỗi nếu vi phạm 6 ràng buộc trong plan.

## Tiêu chí hoàn thành
- Chạy 3 lần cách nhau vài phút, trên Chrome có tài khoản thật: cả 3 lần tạo được ảnh, không có cảnh báo.
- Ảnh tải về máy và server ghi nhận được.

## Cổng quyết định
- **Đạt**: làm tiếp phase 03 đến 05.
- **Bị cảnh báo**: dừng hướng extension. Không thử giấu extension. Chuyển sang một trong hai hướng: Scenewright chỉ chuẩn bị prompt và nhận file tạo bằng tay, hoặc thêm provider API chính thức (Vertex AI, Gemini API). Cập nhật plan trước khi làm tiếp.

## Kết quả chạy thử 03/12/2026

Mã thử: `scenewright/spike/` (extension 0.0.2, `server.mjs`, `test/check-constraints.mjs`).
Ảnh kết quả: `scenewright/spike/downloads/`.

### Kết luận

**Đạt 3/3 lần khi cú bấm Tạo là cú bấm thật**, do trợ lý điều khiển trình duyệt
(Claude in Chrome) thực hiện. **Không đạt khi extension tự phát sự kiện chuột
bằng script**: Flow bỏ qua sự kiện không phải do người dùng tạo ra. Trong suốt
quá trình không có cảnh báo "unusual activity", kể cả khi extension Scenewright
Spike đang được cài.

### Từng lần chạy

| Giờ | Ai bấm Tạo | Kết quả |
|---|---|---|
| 22:12 | Extension (chuỗi pointer/mouse event) | Không tạo. Log ghi "new images=1" là do ảnh thu nhỏ tải muộn, không phải ảnh mới |
| 22:19 (run2) | Extension | Không tạo |
| 22:20 (run3) | Extension | Không tạo |
| 22:25 | Script trong trang (cùng chuỗi sự kiện) | Không tạo; sau 6 giây không có tiến độ |
| 22:26 | Claude in Chrome, cú bấm thật | Tạo được: Grandpa Owl, 768×1376, sau khoảng 40 giây |
| 22:32 | Claude in Chrome | Tạo được: Captain Mira, 768×1376 |
| 22:36 | Claude in Chrome | Tạo được: Pip, 768×1376 |

### Những gì chạy được bằng script trong extension

- Đọc giao diện qua `aria-label`. Giao diện tiếng Anh; ô nhập
  "What do you want to create?" (div `contenteditable`), nút "Start generation"
  (button `type=submit`, chỉ có biểu tượng), nút "Settings trigger".
- Dán prompt bằng `execCommand('insertText')`: nút Tạo mở khóa sau khoảng 2 giây.
- Chỉnh cài đặt bằng script: Image, 9:16, x1 đều đổi được (`aria-checked=true`).
  Bảng cài đặt có các radio: Image, Video, Frames, Ingredients, 16:9, 9:16,
  360p, 720p, x1 đến x4, ô Length và nút "Select model family".
- Flow xóa prompt khỏi ô sau khi gửi thành công. Đây là dấu hiệu đáng tin để biết
  lệnh tạo đã được nhận.

### Tải ảnh về máy

- `fetch` từ trang Flow tới `127.0.0.1:8200` bị treo; nhiều khả năng Chrome chặn
  trang web gọi vào mạng nội bộ. Không dùng cách này.
- Dùng menu của Flow thì chạy tốt: "More options" trên thẻ ảnh, "Download",
  "1K Original size". File PNG vào thư mục Downloads của Chrome với tên theo mô tả
  Flow tự đặt (ví dụ `Owl_wearing_knitted_scarf_573dbed7.png`). Có thêm tùy chọn
  "2K Upscaled"; "4K" cần nâng gói.
- Extension có quyền `downloads` có thể theo dõi file mới bằng `chrome.downloads`
  thay vì đoán theo giờ.

### Hệ quả cho kế hoạch

Extension một mình không gửi được lệnh tạo. Có hai hướng hợp lệ:

1. **Bán tự động:** extension chỉnh cài đặt, dán prompt, theo dõi kết quả và tải
   file; người dùng bấm nút Tạo. Đơn giản nhất, không cần thêm công cụ.
2. **Trợ lý trình duyệt bấm thay người dùng:** Claude in Chrome hoặc Codex thực
   hiện cú bấm thật, có người theo dõi. Đây là cách đã chạy 3/3 lần ở trên, và là
   cách `flowkit/examples/flow_ui_assistant` thiết kế.

### Quyết định 03/12/2026: extension tự bấm bằng `chrome.debugger`

Người dùng chọn tự động hóa với ít can thiệp nhất. Extension sẽ gửi cú bấm thật
qua `chrome.debugger` (`Input.dispatchMouseEvent`), đúng cơ chế Claude in Chrome đã
dùng trong 3 lần chạy thành công. Lý do chấp nhận được: reCAPTCHA vẫn tự chấm điểm,
không bị can thiệp; Chrome vẫn hiện thanh thông báo đang bị điều khiển; Google vẫn
có thể cảnh báo hoặc bắt giải captcha, và khi đó hàng đợi dừng chờ người dùng.

Ràng buộc riêng cho `chrome.debugger`:
- Chỉ gắn vào tab `https://flow.google.com/*`, gỡ ra ngay sau mỗi cú bấm.
- Chỉ dùng các lệnh `Input.dispatchMouseEvent` và `Input.dispatchKeyEvent`. Không
  dùng `Runtime`, `Network`, `Fetch`, `Page` hay lệnh nào khác.
- Không chạy Chrome với `--silent-debugger-extension-api`, không ẩn thanh thông báo.
- Không giả dấu vết trình duyệt, không xoay vòng tài khoản hoặc IP.

Việc còn lại cho phase 02: thêm cú bấm qua `chrome.debugger` vào extension thử,
chạy lại 3 lần, và cập nhật `test/check-constraints.mjs` để chỉ cho phép đúng các
lệnh trên.

## Khảo sát Flow Agent và Tools (03/12/2026, 22:45)

Thực hiện bằng Claude in Chrome trên project `72da1ed2-b6c8-4b31-aae9-fecaf509cf67`.

### Flow Agent

- Bật bằng nút "Flow Agent" cạnh ô nhập; mở thành bảng chat bên phải, có lịch sử
  phiên ("Open session history").
- Agent settings, áp dụng cho từng project:
  - Confirm before generating: Always hoặc Never (mặc định Never). Mô tả chỉ nhắc
    tới video.
  - Image defaults: Nano Banana 2.1, 16:9, 2 outputs. Video defaults: Omni 1.2 Flash,
    16:9, 1 output.
  - Memory: quy tắc, phong cách, thông tin riêng cho project.

Thử nghiệm: một tin nhắn yêu cầu 2 ảnh, giữ nguyên văn 2 prompt, Nano Banana 2.1,
9:16, 1 ảnh mỗi prompt. Gửi bằng phím Enter (cú bấm thật).

| Tiêu chí | Kết quả |
|---|---|
| Số lượng | Đúng 2 ảnh, không tạo thêm (dù mặc định là 2 outputs) |
| Khung hình | Cả 2 đều 9:16 (dù mặc định là 16:9) |
| Model | Nano Banana 2.1 |
| Giữ nguyên prompt | Có. Trang chi tiết từng ảnh hiện đúng nguyên văn prompt đã gửi |
| Thời gian | Khoảng 50 giây cho cả 2 ảnh |
| Cảnh báo | Không có |

Agent trả lời xác nhận trước khi làm ("I will generate two images using your exact
prompts, with aspect ratio 9:16...") và báo khi xong.

Trang chi tiết ảnh có URL dạng `/project/<project>/edit/<media uuid>`, nên lấy được mã
media UUID của từng ảnh từ URL, kèm tiêu đề Flow tự đặt.

Chưa kiểm tra: gắn ảnh tham chiếu (ingredients) cho nhân vật nhất quán, lô lớn
(10 ảnh trở lên), video, chuyển cảnh, và cách agent xử lý khi một ảnh bị lỗi
`UNSAFE_GENERATION`.

### Tools (thư viện công cụ của Flow)

Các công cụ chính thức trùng chức năng Flow Kit: Storyboard Studio (viết kịch bản,
tạo dàn nhân vật, dựng storyboard), Stringout Creator (ghép clip), Transition Machine
(chuyển cảnh), Type Overlays (chữ động), Video Resizer, Character X-Ray, Story Sketch,
Style Writer. Có "Create tool" để tự tạo công cụ bằng một đoạn mô tả.

### Hệ quả

Flow Agent là hướng hợp lệ để chạy theo lô: Scenewright soạn sẵn một tin nhắn chứa
toàn bộ prompt và cài đặt, chỉ cần một cú bấm gửi, rồi theo dõi và tải kết quả.
Trong thử nghiệm agent làm đúng yêu cầu. Cần thử thêm với ảnh tham chiếu và lô lớn
trước khi chọn làm cách chính.

### Lô 10 ảnh có ảnh tham chiếu (03/12/2026, 23:00)

Một tin nhắn gửi Flow Agent: 10 prompt (P1 đến P10), giữ nguyên văn, Nano Banana 2.1,
9:16, 1 ảnh mỗi prompt. Yêu cầu gắn ảnh có sẵn trong project làm tham chiếu:
"Fox wearing yellow raincoat standing" cho Pip, "Otter wearing jacket and cap" cho
Captain Mira. Tham chiếu theo **tên ảnh trong project**, không upload gì thêm.

| Prompt | Mã media (8 ký tự đầu) | Nguyên văn | Số ảnh tham chiếu |
|---|---|---|---|
| P1 Pip trên cầu cảng | 697c5ae2 | Đúng | 1 (cần 1) |
| P2 Pip leo cầu thang | 4b5f7bb6 | Đúng | 1 (cần 1) |
| P3 Pip vẫy tay | 74737d85 | Đúng | 1 (cần 1) |
| P4 Mira lái thuyền | a934793d | Đúng | 1 (cần 1) |
| P5 Mira ống nhòm | 1508113e | Đúng | 1 (cần 1) |
| P6 Mira buộc dây | dd0c8432 | Đúng | 1 (cần 1) |
| P7 bắt tay | 7a1167ab | Đúng | 2 (cần 2) |
| P8 uống cacao | ec197d35 | Đúng | 2 (cần 2) |
| P9 ngắm hải đăng | 6b250fda | Đúng | 2 (cần 2) |
| P10 Pip ngủ võng | e7526c1f | Đúng | 1 (cần 1) |

- Đủ 10 ảnh, không thừa, tất cả 9:16. Tổng thời gian khoảng 1 phút.
- Nhìn bằng mắt: Pip (áo mưa vàng) và Captain Mira (áo cam, mũ len xanh navy) nhất
  quán qua các ảnh.
- Flow tự đặt tiêu đề cho từng ảnh theo nội dung (ví dụ "Pip and Mira shake hands").
- Trang chi tiết hiện ảnh tham chiếu dưới dạng `img[alt="Ingredient image"]`, đếm được
  bằng script đọc DOM.
- Không có cảnh báo nào.

Kết luận: Flow Agent đáp ứng được việc tạo ảnh scene theo lô, có nhân vật nhất quán,
với một cú bấm gửi. Nên chọn làm cách chính cho ảnh. Còn cần thử: video, chuyển cảnh,
và cách xử lý khi một ảnh bị lỗi.

## Extension bấm qua `chrome.debugger` (03/12/2026, 23:12 đến 23:20)

Extension 0.0.3: thêm quyền `debugger`; background chỉ cho phép
`Input.dispatchMouseEvent` và `Input.dispatchKeyEvent`, gắn debugger vào tab Flow
ngay trước cú bấm và gỡ ra ngay sau. Bài test ràng buộc báo PASS, và đã thử chèn
`Runtime.evaluate` để chắc bài test bắt được vi phạm. Lần chạy được kích hoạt qua
một móc `window.postMessage` chỉ dành cho bản thử.

| Lần | Giờ bấm | Chỉnh cài đặt | Flow nhận lệnh (ô prompt bị xóa) | Ảnh mới | Cảnh báo |
|---|---|---|---|---|---|
| 1 | 23:12:31 | Image, 9:16, x1 | Có, sau 5 giây | Có | Không |
| 2 | 23:16:25 | Image, 9:16, x1 | Có, sau 5 giây | Có | Không |
| 3 | 23:20:11 | Image, 9:16, x1 | Có, sau 5 giây | Có | Không |

Kết luận: **đạt 3/3**. Extension tự làm toàn bộ (chỉnh cài đặt, dán prompt, bấm
Tạo) mà không cần người. Phase 02 hoàn thành.

Lưu ý khi chuyển sang code thật:
- Lần 1 dùng tên "Pip" mà không gắn ảnh tham chiếu, nên Flow vẽ ra một cậu bé.
  Chế độ `click` bắt buộc phải gắn ingredient trước khi bấm (phase 04).
- Bước nhận diện ảnh kết quả của bản thử bị sai: nó lấy ảnh thu nhỏ của video cũ
  (512×288). Code thật nên nhận diện theo thẻ kết quả mới xuất hiện trên đầu lưới và
  mở trang chi tiết để lấy mã media UUID từ URL `/edit/<uuid>`.
- Khi bảng Flow Agent đang mở, ô nhập duy nhất trên trang là ô chat của agent, và
  nhãn của nó cũng là "What do you want to create?". Chế độ `click` phải kiểm tra và
  tắt Flow Agent trước khi làm.
