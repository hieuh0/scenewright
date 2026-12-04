# Chạy thật: nhân vật Flow có giọng nói (04/12/2026, 13:40–14:02)

Kế hoạch: [plan.md](../261204-1332-flow-characters/plan.md). Project Scenewright "Lighthouse Fox" (`e92c309e`), project Flow "FK Smoke Test" (`72da1ed2`). Suốt buổi Flow không đưa ra cảnh báo nào.

## Diễn biến

| Giờ | Việc | Kết quả |
|-----|------|---------|
| 13:42 | Sao lưu DB | `~/.scenewright/backups/scenewright-261204-1345-before-005.db` (42 job). Migration 005 chạy xong, 42 job còn nguyên |
| 13:42 | Mai, lần 1 | Lỗi ở bước giọng. Bấm một giọng thì Flow gắn luôn và đóng hộp chọn, nên ô kiểu diễn không còn đó. Để lại nháp `c209318d`. Sửa: nhận biết hộp đóng, mở lại bằng nút `voice_selection <giọng>` |
| 13:44 | Kiểm tra nháp sau khi tab tải lại | Tên vẫn là "Untitled character", tính cách trống, chỉ giọng được lưu. Sửa: phát `change` và `blur` sau khi gõ |
| 13:44 | Mai, lần 2 | Lỗi: hộp giọng không đóng sau "Add to character". Thì ra khi có kiểu diễn, Flow tạo giọng mới với ô "Enter voice name" (mặc định "Achernar custom") và nút "save Save new voice". Tên và tính cách lần này đã lưu được. Để lại nháp `11ad3f83` tên "Mai". Sửa: đặt tên giọng "<tên nhân vật> voice" rồi bấm lưu |
| 13:46 | Mai, lần 3 | **Đạt**, khoảng 45 giây. Nhân vật Flow `253b48d0`, giọng Achernar có kiểu diễn riêng |
| 13:47 | Bim | **Đạt** ngay lần đầu, khoảng 40 giây (`622eca46`, giọng Fenrir). Đi qua nút "add New character" vì project đã có nhân vật |
| 13:50 | Hỏi người dùng về 3 nháp thừa | Chọn "Tôi tự dọn". Thêm: job tạo nhân vật bị lỗi tự bỏ nháp vào Thùng rác, và route `POST /projects/:id/flow-characters/discard` |
| 13:56 | Dọn `f6b5a7c1`, `c209318d` (Untitled) và `11ad3f83` (Mai trùng tên) | **Đạt** cả 3. Driver mở lần lượt các thẻ cùng tên cho đến khi gặp đúng mã. "Move to trash" không hỏi xác nhận. Danh sách Characters chỉ còn Mai và Bim |
| 13:58 | Ảnh scene Ep 3 (dọc, `click`), gắn nhân vật Mai và Bim từ tab Characters | **Đạt** ngay lần đầu, 768x1376, Mai và Bim đúng ngoại hình (`image-5fcb50ee-56457e68.png`) |
| 13:59 | Video Omni 1.2 Flash, chế độ tham chiếu, 8 giây, gắn 2 nhân vật và ảnh scene | **Đạt** ngay lần đầu, khoảng 1,5 phút: 720x1280, 8,0 giây, có tiếng (`video-5fcb50ee-8ef49080.mp4`). whisper chép lời đúng từng chữ: "Bim, look! The fishing boats are coming home. Then let us light the lamp, Mai." Câu của Mai có cao độ trung vị khoảng 390 Hz (giọng cao của bé gái), câu của Bim khoảng 281 Hz. Hình đúng: Mai chỉ tay, Bim đáp, cuối clip Mai thắp đèn |

## Kết luận
- Đạt cả 6 tiêu chí của kế hoạch.
- Credit đã tốn: 1 video Omni 8 giây. Tạo nhân vật, dọn nháp và ảnh đều miễn phí.
- Hai nhân vật nói bằng hai giọng khác nhau. Đo cao độ không chứng minh được đó đúng là Achernar và Fenrir; người dùng nên nghe thử.
- Test `run-queue.test.ts` ("stops an aborted run…") lỗi 2 trong khoảng 7 lần chạy, chỉ khi máy đang build song song. Lỗi có từ trước, không liên quan phần nhân vật.

## Còn mở
- Flow Agent vẫn dùng ảnh tham chiếu theo tên, chưa thử gọi nhân vật trong tin nhắn.
- Chưa biết "Done" có bắt buộc hay không: tên, tính cách và giọng đã được lưu từ trước khi bấm Done.
