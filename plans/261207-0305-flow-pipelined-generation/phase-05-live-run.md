---
phase: 5
title: "Chạy thật trên Flow"
status: pending
priority: P1
effort: "3h"
dependencies: [4]
---

# Phase 5: Chạy thật trên Flow

## Goal
Chứng minh trên Flow thật rằng hàng đợi giữ 4 lượt render cùng lúc, khớp đúng kết quả và không bao giờ gửi lại job. Ghi nhật ký chạy.

## Chi phí
Khoảng 140 credit: 4 video Omni 1.2 Flash (khoảng 24 credit mỗi video) và 4 video Veo 3.1 Lite (10 credit mỗi video). Ảnh Nano Banana 2.1 không tốn credit.

## Tasks & Steps
1. Build extension rồi để server tự nạp lại. Dùng project Flow thử "Title Check".
2. **Ảnh:** xếp 6 job ảnh click với 6 prompt khác nhau, `max_in_flight = 4`.
   - Kỳ vọng: 4 lượt render cùng lúc, lượt 5 và 6 chỉ được gửi khi có job xong. Cả 6 file khớp đúng prompt.
3. **Video Omni 1.2 Flash** (model dự án dùng chính, khoảng 24 credit mỗi video): xếp 4 job, gồm cả job có ảnh tham chiếu hoặc khung đầu (`i2v`/`r2v`). Ngày 07/12 mới thử tay với Veo nên đây là lần đầu kiểm tra Omni chạy song song. Nếu Flow chặn khi chạy 4 lượt Omni cùng lúc thì cần giới hạn số lượt riêng cho từng model.
4. **Video Veo 3.1 Lite:** xếp 4 job `t2v`.
   - Ghi thời điểm gửi và thời điểm tải xong của từng job.
   - So với lần thử tay ngày 07/12 (4 video xong trong khoảng 100 giây) và với ước tính chạy tuần tự (6–8 phút).
5. **Mất kết nối:** khi đang có 2–3 job chờ, tắt server hoặc ngắt extension.
   - Kỳ vọng: không job nào được gửi lại, và sau khi kết nối lại một lượt thu lấy đủ kết quả.
6. **Ô lỗi (nếu gặp tự nhiên):** ghi lại DOM của ô lỗi khi có nhiều lượt cùng chạy, để xác nhận cách gán lỗi ở phase 3. Không cố tạo prompt vi phạm chính sách để gây lỗi, vì có thể bị cảnh báo.
7. **Giới hạn của Flow:** quan sát xem Flow có từ chối khi có 4 lượt video cùng chạy không. Nếu Flow từ chối, hạ mặc định `max_in_flight` và ghi lý do.
8. Ghi `plans/reports/<YYMMDD-HHMM>-live-pipelined-generation-run-log.md` theo mẫu các run log trước (bảng giờ, việc, kết quả và sửa đổi).

## Verification
- Tất cả tiêu chí hoàn thành trong `plan.md` đều có bằng chứng trong run log.
- Không có cảnh báo "unusual activity" hay captcha. Nếu có thì dừng ngay, ghi lại và báo người dùng.
