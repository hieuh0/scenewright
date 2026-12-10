# Scenewright: chuyển Flow Kit sang dự án mới, điều khiển giao diện web

Trạng thái: **Code xong các phase còn trong phạm vi (offline), chờ nghiệm thu live** theo [checklist](live-acceptance-checklist.md). Ngày lập: 03/12/2026. Cập nhật: 03/12/2026 (thêm Flow Agent, bỏ tương thích API Flow Kit); 04/12/2026 (bỏ tạo nhạc Suno, upload YouTube và import dữ liệu Flow Kit theo yêu cầu).
Nguồn: `/Users/hieuho/Desktop/flowkit` (Flow Kit 1.3.1, khoảng 16.400 dòng Python
trong `agent/`, 43 skill, dashboard React, extension MV3).

## Mục tiêu

Một dự án độc lập, chuyển toàn bộ tính năng của Flow Kit sang. Điểm khác cốt lõi:
tạo ảnh và video bằng cách **thao tác trên giao diện Flow như một người dùng**,
thay cho việc extension gửi request ngầm. Lý do: ngày 03/12/2026 Google đã bắt đầu
chặn extension Flow Kit vì nó can thiệp vào reCAPTCHA (xem
`flowkit/plans/reports/261203-2017-incident-flow-unusual-activity.md`).

Flow Kit chỉ là **nguồn tham khảo quy trình**: mô hình dữ liệu, chuỗi scene, quy tắc
viết prompt, hậu kỳ, xuất bản. Không giữ đường dẫn API, transport hay extension của
Flow Kit; API của Scenewright thiết kế mới.

Có hai cách gửi lệnh tạo lên Flow (gọi là "driver"), đều đã kiểm chứng ngày 03/12:

| Driver | Cách làm | Số cú bấm thật | Dùng khi |
|---|---|---|---|
| `agent` (mặc định) | Gửi một tin nhắn cho **Flow Agent** chứa toàn bộ prompt, cài đặt và tên ảnh tham chiếu | 1 cho cả lô | Tạo theo lô |
| `click` | Extension chỉnh cài đặt, dán prompt, gắn ingredient, bấm Tạo qua `chrome.debugger` | 1 cho mỗi ảnh | Tạo lại ảnh lỗi, cần kiểm soát chi tiết từng ảnh |

## Ràng buộc bắt buộc

Các ràng buộc này áp dụng cho mọi phase và không được nới lỏng:

1. Content script chạy trong isolated world. Không chèn script vào MAIN world của trang.
2. Không đọc, bọc, thay thế hay nạp lại reCAPTCHA. Không đóng gói sẵn script của Google.
3. Không sửa header (`Referer`, `Origin`, cookie) và không dùng `declarativeNetRequest`
   để đổi request của Flow.
4. Không gọi RPC `batchexecute` của Flow trực tiếp. Mọi lệnh tạo đều đi qua nút bấm
   trên giao diện.
5. Cú bấm thật gửi qua `chrome.debugger`, chỉ với `Input.dispatchMouseEvent` và
   `Input.dispatchKeyEvent`, chỉ trên tab Flow. Không ẩn thanh thông báo của Chrome.
6. Gặp thông báo "unusual activity", captcha hoặc cảnh báo extension thì dừng cả
   hàng đợi và báo người dùng. Không tự giải captcha, không tự thử lại.
7. Mỗi lúc chỉ một thao tác bấm (một đơn vị gửi hoặc thu, hoặc một lô Flow Agent);
   tối đa `max_in_flight` (≤ 4) lượt đang render trên Flow; có khoảng nghỉ giữa các
   lần gửi; kiểm tra trần credit cho từng job và cho tổng các lượt đang render.
   (Người dùng đồng ý sửa ngày 07/12/2026, xem
   [plan cuốn chiếu](../261207-0305-flow-pipelined-generation/plan.md). Trước đó:
   mỗi lúc chỉ chạy một job hoặc một lô gửi Flow Agent.)

## Ngoài phạm vi

- Mọi kỹ thuật né cơ chế phát hiện của Google: giấu extension, giả dấu vết trình
  duyệt, xoay vòng tài khoản hoặc IP.
- Giải captcha tự động.
- Chạy không có người theo dõi ở quy mô lớn.

## Chọn ngôn ngữ: Node.js + TypeScript

| Tiêu chí | TypeScript (Node) | Go | Rust | Python |
|---|---|---|---|---|
| Extension (bắt buộc là JS/TS) dùng chung kiểu dữ liệu với server | Có, cùng một package | Không | Không | Không |
| Thư viện cần dùng: Playwright, googleapis, Anthropic SDK, Fastify, SQLite | Đủ cả, chính chủ | Thiếu Playwright chính chủ, SDK AI kém hơn | Thiếu nhiều | Đủ |
| Tốc độ viết và sửa | Nhanh | Trung bình | Chậm | Nhanh |
| Hiệu năng cần thiết | Đủ | Thừa | Thừa | Đủ |
| Phân phối | Node 22 hoặc đóng gói một file | Một file nhị phân | Một file nhị phân | venv |
| Dashboard hiện tại (React + Vite) | Cùng ngôn ngữ, chung monorepo | Khác ngôn ngữ | Khác ngôn ngữ | Khác ngôn ngữ |

Kết luận: chọn **TypeScript trên Node.js 22 LTS**. Toàn bộ khối lượng công việc là
chờ I/O: Flow mất vài phút cho mỗi lần tạo, ffmpeg chạy ngoài tiến trình, các CLI AI
chạy ngoài tiến trình. Vì thế hiệu năng của ngôn ngữ không phải nút thắt. Thứ quyết
định là một ngôn ngữ duy nhất cho server, extension và dashboard, dùng chung định
nghĩa job giữa server và extension. Go hoặc Rust chỉ đáng cân nhắc nếu sau này cần
phát hành một file nhị phân không phụ thuộc Node; khi đó chỉ viết lại server, giữ
nguyên extension và dashboard.

Ngăn xếp đề xuất: pnpm workspaces, Fastify, `zod` cho schema, `better-sqlite3`,
Vitest, extension MV3 build bằng Vite, dashboard React + Vite chuyển từ `flowkit/dashboard`.

## Kiến trúc

```
scenewright/
  apps/server      Fastify: REST API, hàng đợi job, SQLite, hậu kỳ (ffmpeg, TTS, nhạc nền có sẵn, SEO YouTube)
  apps/extension   MV3: nhận job từ server, chạy driver `agent` hoặc `click` trên tab Flow, gửi kết quả về
  apps/dashboard   React: trạng thái project, review board
  packages/shared  Kiểu dữ liệu và schema zod dùng chung (job, entity, scene)
  skills/          Các skill sw-* chuyển từ fk-*
```

Luồng một lô ảnh với driver `agent`: server gom các job thành một lô, extension lấy
lô qua WebSocket tới `127.0.0.1`, soạn tin nhắn cho Flow Agent, gửi bằng một cú bấm
thật, chờ agent báo xong, đọc trang chi tiết từng ảnh (mã media UUID trong URL
`/edit/<uuid>`, prompt, số ảnh tham chiếu) để đối chiếu, tải file, rồi báo về server.
Ảnh không khớp được tạo lại bằng driver `click`.

## Các phase

| # | Phase | Phụ thuộc | Trạng thái |
|---|---|---|---|
| 01 | [Nền móng: monorepo, SQLite, API quản lý](phase-01-foundation.md) | không | Xong (04/12) |
| 02 | [Kiểm chứng: extension bấm UI tạo 1 ảnh](phase-02-ui-extension-spike.md) | 01 | **Xong** (03/12): extension bấm qua `chrome.debugger` đạt 3/3; Flow Agent đạt lô 10 ảnh có tham chiếu |
| 03 | [Hàng đợi job, worker, driver `click`](phase-03-job-queue.md) | 02 | Code xong (04/12), chờ nghiệm thu live |
| 03b | [Driver `agent`: Flow Agent](phase-03b-flow-agent-driver.md) | 03 | Code xong (04/12), chờ nghiệm thu live |
| 04 | [Tạo ảnh: tham chiếu, scene, chỉnh sửa, upload](phase-04-image-pipeline.md) | 03, 03b | Code xong (04/12), chờ nghiệm thu live |
| 05 | [Tạo video: i2v, Omni, nối cảnh](phase-05-video-pipeline.md) | 04 | Code xong (04/12), chờ nghiệm thu live |
| 06 | [Hậu kỳ: ghép, thuyết minh, nhạc nền có sẵn, review](phase-06-post-production.md) (không tạo nhạc Suno) | 01 | Code xong (04/12), chờ nghiệm thu live |
| 07 | [Xuất bản: SEO, thumbnail, logo](phase-07-publishing.md) (không upload YouTube) | 06 | Code xong (04/12), chờ nghiệm thu live |
| 08 | [Skill, dashboard, chẩn đoán](phase-08-skills-dashboard.md) | 03 | Code xong (04/12), chờ nghiệm thu live |
| 09 | [Chuyển dữ liệu từ Flow Kit](phase-09-data-migration.md) | 01 | **Bỏ** (04/12, theo yêu cầu): Flow Kit chỉ là nguồn tham khảo tính năng và quy trình, dữ liệu Scenewright bắt đầu mới. Code import, bảng `flowkit_import` và `media_redownload` đã gỡ |

Phase 06 và 07 không phụ thuộc vào Flow nên làm song song với 02–05 được.

## Tiêu chí hoàn thành chung

- Mọi tính năng trong [bảng đối chiếu](feature-parity.md) có bản tương ứng, hoặc
  được ghi rõ lý do bỏ.
- Chạy hết một pipeline mẫu (project 2 scene, 2 nhân vật): tạo ảnh tham chiếu, ảnh
  scene, video, ghép, thuyết minh. Trong suốt quá trình không có cảnh báo
  "unusual activity".
- Không file nào vi phạm 7 ràng buộc bắt buộc. Có một bài test tự động quét
  manifest và mã extension để kiểm tra điều này.

## Rủi ro chính

| Rủi ro | Ảnh hưởng | Cách xử lý |
|---|---|---|
| Google bắt đầu chặn extension chỉ bấm giao diện | Không làm được phase 03–05 | Dừng ngay, không tìm cách giấu extension. Chuyển sang driver `agent` bấm tay (1 cú bấm mỗi lô) |
| Cú bấm qua `chrome.debugger` bị chấm là "giống máy" | Điểm reCAPTCHA thấp, bị cảnh báo | Ưu tiên driver `agent` để giảm số cú bấm; driver `click` di chuột qua vài điểm, bấm lệch tâm, độ trễ ngẫu nhiên (phase 03) |
| Flow Agent làm sai ý (tự sửa prompt, đổi cài đặt, thiếu ảnh) | Ảnh không đúng scene | Bắt buộc đối chiếu sau mỗi lô; ảnh sai tạo lại bằng driver `click` |
| Flow Agent thay đổi hành vi hoặc bị gỡ | Mất driver mặc định | Driver `click` vẫn làm được mọi việc, chỉ chậm hơn |
| Giao diện Flow thay đổi | Bộ chọn nút hỏng | Gom bộ chọn vào một file, ưu tiên tìm theo vai trò và nhãn, có lệnh tự kiểm tra bộ chọn |
| Điều khoản sử dụng của Google Flow | Rủi ro tài khoản | Người dùng tự quyết; giữ tốc độ như người thật, luôn có người theo dõi |
| Mất tính năng không có trên giao diện | Thiếu tính năng | Ghi rõ trong bảng đối chiếu, không giả lập bằng RPC ngầm |

## Câu hỏi còn mở

Đã trả lời:
- Giao diện Flow: tiếng Anh (probe ngày 03/12).
- Không giữ API tương thích với Flow Kit; chỉ học lại quy trình.
- Scenewright để trên máy trước, chưa đưa lên GitHub.
- Thử video qua Flow Agent để tới đầu phase 05.

Không còn câu hỏi mở. Sẵn sàng bắt đầu phase 01.
