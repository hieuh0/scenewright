# Thử hướng bắt API khi tạo ảnh Nano Banana 2.1 (08/12/2026)

Cách làm: dùng Chrome thật (đã đăng nhập), project Flow "Title Check". Chọn Image, Nano Banana 2.1, 9:16, x1 (0 credit), gõ một prompt rồi bấm Tạo. Chỉ quan sát danh sách request mạng của tab và `performance.getEntriesByType('resource')`. Không đọc nội dung response, không bọc `fetch`, không sửa extension Scenewright.

## Quan sát

| Thời điểm (ms từ lúc tải trang) | Request | Thời lượng | Kích thước truyền |
|---|---|---|---|
| ~26 500 | reCAPTCHA Enterprise `clr` (lấy token trước khi gửi) | ngắn | — |
| 26 518 | `batchexecute?rpcids=ogiZ0b` (lệnh tạo) | **22 049 ms** | 866 byte |
| 30 139 | `batchexecute?rpcids=WuwhI` | 332 ms | 445 byte |
| 48 572 | `batchexecute?rpcids=ngNC2` | 262 ms | 514 byte |
| 48 575 | `batchexecute?rpcids=as29s` | 581 ms | 894 byte |
| sau đó | ảnh thumbnail `flow.google.com/asb/...=s512-rw` | — | — |

- Request tạo `ogiZ0b` **giữ kết nối mở cho tới khi ảnh xong** (khoảng 22 giây). Trong lúc đó ô trên lưới hiện "70%". Trang không hỏi trạng thái định kỳ.
- Ngay khi `ogiZ0b` trả về, trang gọi `ngNC2` và `as29s` (có lẽ để đọc chi tiết media), rồi tải thumbnail.
- Ô kết quả: tiêu đề "Paper boat floating on pond", `data-media-id` `224b7f7c-e63f-48cc-ac36-53b41691d965`.
- Flow không hiện cảnh báo nào.

## Ý nghĩa cho hướng bắt API

- **Điểm mạnh:** mỗi lần bấm Tạo ứng với đúng một request `ogiZ0b`, và request đó kết thúc khi kết quả xong. Nếu đọc được response thì biết chắc kết quả thuộc lần gửi nào, không cần so prompt. Khi nhiều lượt render cùng lúc, mỗi lượt có request riêng.
- **Chưa biết:** response `ogiZ0b` (866 byte nén) có chứa media id và trạng thái lỗi hay không. Công cụ quan sát lần này không đọc được nội dung. Muốn biết phải dùng `chrome.debugger` với `Network.getResponseBody`, tức nới ràng buộc 5, hoặc bọc `fetch` trong MAIN world, tức vi phạm ràng buộc 1.
- **Rủi ro:** request mở 22 giây với ảnh; với video có thể vài phút. Để đọc response, debugger phải gắn suốt thời gian đó, nên thanh cảnh báo của Chrome hiện liên tục. Định dạng `batchexecute` không có tài liệu, có thể đổi theo bản build (`bl=boq_labs-ai-sandbox-frontend_20261207.00_p0`).

## Bước tiếp theo nếu đi tiếp

Một spike riêng trong extension: khi bấm Tạo, gắn `chrome.debugger`, bật `Network.enable`, đợi `ogiZ0b` xong, lấy response bằng `Network.getResponseBody` rồi ghi log. Thử với 1 ảnh (0 credit), sau đó 2 ảnh gửi gần nhau. Việc này cần người dùng đồng ý nới ràng buộc 5 trong thời gian spike.

## Spike nhóm 2: thời điểm kết thúc request, không đọc nội dung (08/12/2026, 09:50–09:56)

Cách làm: cùng project và cài đặt (Nano Banana 2.1, 0 credit). Một `PerformanceObserver` ghi thời điểm từng request `batchexecute` kết thúc, và một `MutationObserver` ghi trạng thái 5 ô đầu lưới. Cả hai đều chỉ đọc, chạy bằng công cụ trình duyệt của phiên làm việc, không bọc `fetch`. Gửi ảnh A và B cách nhau khoảng 7 giây, sau đó gửi thêm C. Thời gian tính bằng ms từ lúc tải trang.

| Ảnh | Gửi (`ogiZ0b` bắt đầu) | `ogiZ0b` kết thúc | Ô lên 100% | Ô có `data-media-id` | Tiêu đề khi xong |
|---|---|---|---|---|---|
| A | 15 668 | 38 490 | 38 497 | 39 206 (`fec82a49…`), ngay sau `as29s` xong (39 204) | Red kite flying over wheat |
| B | 22 856 | 45 463 | 45 471 | 45 940 (`349be140…`), ngay sau `as29s` xong (45 938) | Yellow lighthouse on rocky shore |
| C | 71 327 | 92 721 | — | `fd494252…` | Green hot air balloon flying |

Kết quả:
1. **Mỗi lần gửi có đúng một `ogiZ0b`, và request đó kết thúc trong vòng 10 ms trước khi ô của chính nó lên 100%.** Khi nhiều ảnh render cùng lúc, mỗi ảnh có request riêng và ô riêng. Trong lần thử này, A và B kết thúc theo thứ tự gửi.
2. **Trong lúc render, `aria-label` của ô là nguyên văn prompt** (ví dụ "A red kite labeled Spike A flying over a wheat field, flat illustration"). Khi xong, nó đổi thành tiêu đề ngắn Flow đặt. Ô xuất hiện ở đầu lưới ngay khi bấm gửi (khoảng 0,8 giây sau), với "0%".
3. **Ô là cùng một phần tử DOM từ lúc gửi tới lúc xong** (thử với C): phần tử vẫn còn trong trang, vẫn ở vị trí 0, được thêm `data-media-id` và đổi nhãn, không bị tạo lại.
4. Không có cảnh báo của Flow. Tốn 0 credit.

## Ý nghĩa

- Không cần đọc nội dung response. Ngay sau khi bấm Tạo, content script lấy được ô của job: ô mới ở đầu lưới có `aria-label` đúng bằng prompt. Khi ô đó có `data-media-id` (hoặc khi `ogiZ0b` tương ứng kết thúc), ta biết media id của chính job đó mà không phải mở trang chi tiết hay so prompt trên trang chi tiết.
- Thời điểm kết thúc của `ogiZ0b` là tín hiệu "xong" thứ hai, độc lập, dùng để kiểm tra chéo.

## Chưa kiểm chứng

- Content script trong **isolated world** có nhận được các mục `PerformanceObserver` của trang không. Lần thử chạy trong ngữ cảnh trang. Nếu không nhận được thì vẫn có thể dùng `chrome.webRequest.onCompleted` (chỉ quan sát), hoặc chỉ cần theo dõi ô.
- Khi trang chuyển sang trang chi tiết (để tải file) rồi quay lại, lưới có bị dựng lại không, và có mất phần tử đang giữ không. Nếu có, ô đang render vẫn tìm lại được theo `aria-label` bằng prompt, vì nhãn chỉ đổi khi xong.
- Prompt rất dài có bị cắt trong `aria-label` không (prompt thử chỉ khoảng 80 ký tự).
- Ô video (`flow-video-tile`) có cùng hành vi không, và ô lỗi trông thế nào.
