# Phase 03: Hàng đợi job, worker và driver `click`

## Mục tiêu
Hàng đợi bền vững giao job cho extension, theo dõi trạng thái, không bao giờ bấm Tạo hai lần cho cùng một job.

## Việc cần làm
1. Chuyển mô hình `request` và `provider_job` (lease, heartbeat, claim, complete, fail) từ `flowkit/agent/api/provider_jobs.py` và `assistant_worker.py`.
2. Giao thức job trong `packages/shared`: `prepare`, `submit`, `status`, `download`, `complete`, `fail`.
3. Ghi ý định bấm trước khi bấm (như `mark-submit` trong ví dụ). Nếu mất kết nối giữa chừng thì đối soát theo prompt trên thẻ kết quả, không gửi lại.
4. Một job một lúc, khoảng nghỉ cấu hình được, trần credit mỗi job.
5. Trạng thái tạm dừng toàn hàng đợi khi gặp cảnh báo; chỉ người dùng mở lại được, qua dashboard hoặc CLI.
6. Lưu file kết quả vào `output/<project>/` và ghi đường dẫn cục bộ vào DB.
7. Driver `click`, chuyển từ `scenewright/spike/extension` (đã đạt 3/3 ngày 03/12):
   - Trước khi làm: tắt Flow Agent nếu đang bật (khi bảng agent mở, ô chat của agent có
     cùng nhãn "What do you want to create?").
   - Gắn debugger rồi **mới tính vị trí nút**, vì thanh thông báo của Chrome làm vùng
     hiển thị thấp xuống và ô nhập sát đáy có thể bị đẩy lên.
   - Cú bấm giống người: di chuột qua 3 đến 6 điểm trước khi tới nút, bấm lệch tâm
     ngẫu nhiên trong vùng nút, độ trễ ngẫu nhiên giữa nhấn và nhả.
   - Gỡ debugger ngay sau cú bấm. Nếu người dùng bấm "Cancel" trên thanh thông báo thì
     job thất bại và báo lại, không tự thử lại.
   - Xác nhận Flow đã nhận lệnh khi ô prompt bị xóa. Lấy kết quả theo thẻ mới trên đầu
     lưới và mã media UUID từ trang chi tiết, không đếm `document.images` (bản thử từng
     lấy nhầm ảnh thu nhỏ của video).
8. Bài test ràng buộc: chỉ cho phép lệnh CDP `Input.*`, chặn `--silent-debugger-extension-api`.

## Tiêu chí hoàn thành
- Tắt extension giữa lúc job đang chạy, bật lại: job được đối soát, không bị tạo trùng.
- Gặp cảnh báo giả lập: cả hàng đợi dừng, job còn lại giữ nguyên PENDING.
- Driver `click` tạo đúng 3 ảnh cách nhau vài phút, không cảnh báo, kể cả khi cửa sổ Chrome có thanh thông báo debug.
