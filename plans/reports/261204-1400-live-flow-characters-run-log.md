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

## Sau review (14:05–14:10)
Reviewer độc lập xác nhận ba điểm đúng: migration không mất dữ liệu, job không bao giờ bị gửi lại, và cảnh báo của Flow được xử lý đúng. Reviewer nêu thêm 6 điểm, tất cả đã sửa (commit 3fc1aad và commit sau đó):
- Không cho tạo nhân vật Flow thứ hai cho cùng một entity. Hai nhân vật trùng tên sẽ làm mọi lần chọn bị mơ hồ, nên phải discard nhân vật cũ trước.
- Sau khi bấm Done, chỉ báo đã lưu khi Flow rời khỏi trang hoặc ô tên vẫn còn đúng tên.
- Chỉ tìm tab Characters bên trong hộp chọn, vì mục Characters ở thanh bên trùng tên. Chờ tab được chọn hẳn rồi mới tìm. Khi chọn nhân vật thì không bao giờ lấy nhầm ảnh hay video trùng tên.
- Ghi intent trước khi bỏ một nhân vật vào Thùng rác, và kiểm tra cảnh báo của Flow trước mỗi lần mở thẻ.

| Giờ | Việc | Kết quả |
|-----|------|---------|
| 14:07 | Tạo lại ảnh scene Ep 3 bằng bản đã sửa | Lỗi "the picker has no Characters tab", không tốn gì vì job chưa gửi. Hộp chọn ở ô soạn chính không phải là `dialog`. Sửa: đi ngược lên từ ô tìm kiếm cho đến khung chứa các tab, và trang giả lập trong test cũng đổi theo cho giống Flow |
| 14:08 | Chạy lại | **Đạt** (`image-5fcb50ee-20aed451.png`) |
