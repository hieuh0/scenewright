# Phase 03b: Driver `agent` (Flow Agent)

## Mục tiêu
Tạo cả lô ảnh bằng một tin nhắn gửi Flow Agent, rồi tự đối chiếu từng ảnh với yêu
cầu. Đây là driver mặc định vì chỉ cần một cú bấm thật cho cả lô.

## Đã kiểm chứng (03/12/2026)
- Lô 2 ảnh và lô 10 ảnh: đủ số lượng, đúng 9:16, prompt giữ nguyên văn 12/12, ảnh
  tham chiếu gắn đúng số lượng 10/10, nhân vật nhất quán, khoảng 1 phút cho 10 ảnh.
- Agent tìm ảnh tham chiếu theo **tiêu đề ảnh trong project**.
- Chi tiết: [phase 02](phase-02-ui-extension-spike.md), mục "Khảo sát Flow Agent".

## Việc cần làm
1. **Chuẩn bị project:** đặt Agent settings qua giao diện một lần cho mỗi project
   (Image defaults đúng model và khung hình; Confirm before generating = Never cho
   ảnh). Ghi quy tắc chung vào Memory của agent, ví dụ "luôn dùng prompt nguyên văn".
2. **Soạn tin nhắn lô** từ danh sách job: câu lệnh cố định (số ảnh chính xác, giữ
   nguyên văn, cài đặt, không tạo thêm), danh sách `P1..Pn`, và ánh xạ nhân vật sang
   tiêu đề ảnh tham chiếu. Giới hạn kích thước lô (bắt đầu với 10).
3. **Gửi:** mở bảng agent (hoặc một phiên mới), dán tin nhắn, gửi bằng một cú bấm thật
   (`chrome.debugger`, phím Enter). Ghi ý định gửi trước khi gửi để không gửi trùng.
4. **Chờ xong:** theo dõi câu trả lời của agent ("I've generated all N images") và
   số thẻ mới trên lưới. Có thời gian chờ tối đa.
5. **Đối chiếu** từng ảnh mới qua trang chi tiết (`/edit/<uuid>`), mức kiểm tra là
   tùy chọn `text` (mặc định), `text+vision` hoặc `off`:
   - prompt khớp nguyên văn với một `Pi`;
   - số `Ingredient image` bằng số nhân vật cần tham chiếu;
   - kích thước ảnh đúng khung hình.
   Ghi mã media UUID và tiêu đề vào scene hoặc entity tương ứng.
6. **Xử lý sai lệch:** prompt không có trong lô, thiếu ảnh, thừa ảnh, sai khung hình,
   thiếu tham chiếu. Ảnh thiếu hoặc sai được đưa sang driver `click`. Ảnh thừa được
   đánh dấu, không tự xoá.
7. **Cảnh báo và lỗi:** agent báo lỗi hoặc Flow hiện "unusual activity" hay captcha thì
   dừng cả hàng đợi như driver `click`. Thử nghiệm riêng khi một prompt trong lô bị
   `UNSAFE_GENERATION` để biết agent phản ứng thế nào.
8. **Tải file:** dùng menu Download của Flow ("1K Original size"), theo dõi file mới bằng
   `chrome.downloads`, chép vào `output/<project>/`.

## Tiêu chí hoàn thành
- Lô 10 ảnh scene của project mẫu (2 nhân vật) tạo bằng một cú bấm, đối chiếu tự động
  đạt 10/10, file nằm trong `output/`, mã media ghi đúng vào từng scene.
- Mô phỏng agent làm sai (bỏ một prompt): ảnh thiếu được phát hiện và tạo lại bằng
  driver `click`.

## Rủi ro
- Agent là AI nên hành vi có thể đổi theo thời gian: luôn đối chiếu, không tin câu trả
  lời của agent.
- Tiêu đề ảnh tham chiếu trùng nhau làm agent chọn nhầm: đặt tiêu đề duy nhất khi tạo
  ảnh tham chiếu (phase 04).
