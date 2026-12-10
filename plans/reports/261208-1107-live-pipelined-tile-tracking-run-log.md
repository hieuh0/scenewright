# Chạy thật: giữ ô lúc gửi + cuốn chiếu 4 ảnh Nano Banana 2.1 (08/12/2026, 10:14–11:07)

Project Scenewright "Title Check" (`9d178ab5`), project Flow `5452c7f7`, video thử "Pipeline Probe" (`6baa3b72`) có 4 cảnh. Job `click`, Nano Banana 2.1 (0 credit), `max_in_flight` 4, nghỉ 20–45 giây giữa các lần gửi. Sao lưu DB: `~/.scenewright/backups/scenewright-261208-1020-before-pipelined-live.db`.

| Giờ | Việc | Kết quả | Sửa đổi |
|---|---|---|---|
| 10:15 | 4 ảnh | Cả 4 `PREPARE_FAILED` "Aspect 9:16: expected 1 match": bản Flow 07/12 đổi chọn tỉ lệ ở chế độ Image thành menu "Aspect ratio: 9:16" (mục `menuitemradio` "9:16 Stories"). Chưa bấm gì | `chooseAspect()` dùng nút chọn nếu có, không thì dùng menu |
| 10:17 | 4 ảnh | Cả 4 `DEBUGGER_FAILED` "Generate button is covered". Không có ô mới, Flow không nhận lệnh | Lỗi giờ ghi cả phần tử đang che; không lặp lại ở các lần sau |
| 10:21 | 1 ảnh | Đạt: gửi, trả tab, lượt thu lấy từ ô giữ lúc gửi, tải về | |
| 10:24, 10:31, 10:36 | 4 ảnh mỗi lần | Mỗi lần 2 ảnh đạt, 2 ảnh "Settings panel did not open" | Server ưu tiên gửi hơn thu; `openSettings` bấm lại một lần; thêm log lượt thu |
| 10:36 | Ghi log trên trang | **Nguyên nhân:** tab Flow chuyển sang `hidden` lúc 10:37:12 (cửa sổ bị che): 0 khung hình/giây, bộ hẹn giờ chỉ chạy mỗi 60 giây. Ô của ảnh 2 xong ở Flow lúc 10:39:07 mà 10:40:28 mới cập nhật; bảng cài đặt không mở được | Cần giữ cửa sổ Flow hiện trên màn hình |
| 10:56 | 4 ảnh, tab do người dùng tự mở lại | Job 1 đứng yên tới 11:06 (lại tab bị ẩn). Gửi lúc 11:06:44 | |
| 11:07:00 | | **Flow cảnh báo "We noticed some unusual activity. Note that browser extensions that modify the page may cause issues … You have not been charged"** trên ô của ảnh 1. Hàng đợi tự dừng (`unusual_activity`), lượt thu bị huỷ, job 1 giữ nguyên `RUNNING` để đối soát | Dừng thử nghiệm, chờ người dùng |

## Điều đã chứng minh

- Khi tab hiện: ô của ảnh xong cùng giây với lúc request tạo kết thúc. Mọi ảnh thành công đều được lấy từ ô giữ lúc gửi (log "result from the tile kept at submit"). Không có ảnh nào gán nhầm.
- Khi có cảnh báo, hàng đợi dừng và không tự tiếp tục.

## Chưa chứng minh

- 4 ảnh render chồng lên nhau trên Flow thật: chưa lần nào đạt, vì tab bị ẩn, rồi đến cảnh báo.

## Nghi vấn về cảnh báo (chưa xác định)

- Trong phiên, tôi đã chạy script quan sát **trong trang** Flow (`PerformanceObserver`, `MutationObserver`, đo khung hình) qua công cụ trình duyệt, và đã gắn công cụ đó (một extension khác) vào tab. Cảnh báo nhắc đúng "browser extensions that modify the page".
- Phiên này tạo khoảng 15 ảnh trong 1 giờ, cộng nhiều lần gắn `chrome.debugger`.
- Lần gửi lúc 11:06:44 diễn ra khi tab vừa thoát trạng thái ẩn sau khoảng 10 phút bị giữ giữa chừng.

Trạng thái để lại: hàng đợi dừng; job `b2306f69` RUNNING (đã gửi, Flow báo không tính phí), 3 job còn QUEUED; server vẫn chạy (cổng 8787) nhưng không giao việc khi đang dừng.

## Tiếp tục (11:16–11:46)

| Giờ | Việc | Kết quả |
|---|---|---|
| ~11:15 | Người dùng tự tạo lại prompt bị cảnh báo trên Flow | Bình thường: cảnh báo lúc 11:07 chỉ là tạm thời |
| 11:22:45 | Tiếp tục hàng đợi (huỷ 3 job cũ, xếp 3 ảnh mới) | Probe 2 gửi lúc 11:22:46; 11:22:50 hàng đợi lại dừng: **báo động giả** từ chữ trên ô lỗi cũ lúc 11:06 (extension tìm "unusual activity" trên cả trang) |
| 11:25 | Sửa | Bỏ qua chữ trong ô khi tìm cảnh báo cho cả trang; "unusual activity" trên ô của job làm job đó lỗi và dừng hàng đợi một lần; nhận ra ô lỗi dạng "warning Failed …". Huỷ job Probe 1 cũ (Flow đã từ chối, không tính phí) |
| 11:36:19 | Tiếp tục hàng đợi (người dùng đồng ý) | Probe 3 gửi 11:36:21, Probe 4 gửi 11:36:51, Probe 1 gửi 11:37:32. Lượt thu 11:37:04 có **3 lượt render cùng lúc**. 11:37:30 lấy Probe 3 và 4, 11:38:08 lấy Probe 1, đều từ ô giữ lúc gửi. **3 ảnh mới xong trong 1 phút 47 giây** kể từ lần gửi đầu. Không có cảnh báo |
| 11:46:23 | Probe 2 (gửi trước khi server khởi động lại) | `RECONCILE_NOT_FOUND`, không gửi lại. Extension mất ô đang giữ sau khi nạp lại; cách so prompt trên trang chi tiết không tìm thấy kết quả, và cứ khoảng 30 giây lại mở lại cùng một ô không khớp |

Còn mở:
- Probe 2 có thật được Flow tạo không (khoảng 11:23), và nếu có thì vì sao so prompt trên trang chi tiết không khớp (có thể trang chi tiết rút gọn prompt dài).
- Ô không khớp được mở lại mỗi 60 giây suốt 10 phút: nên bỏ qua lâu hơn.
