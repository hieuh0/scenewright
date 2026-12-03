# Phase 08: Skill, dashboard, chẩn đoán

## Mục tiêu
Người dùng làm việc với Scenewright qua skill và dashboard như với Flow Kit.

## Việc cần làm
1. Viết lại 43 skill `fk-*` thành `sw-*` theo API mới: giữ quy trình và quy tắc viết prompt, bỏ toàn bộ phần nói về RPC, transport batch, token, extension cũ. Skill tạo ảnh và video có tham số `driver` (`agent` mặc định, `click`).
2. Viết lại `sw-doctor` cho các lỗi của cách làm qua giao diện: không thấy tab Flow, bộ chọn hỏng, cảnh báo từ Flow, job đối soát không khớp, Flow Agent làm sai ý (thiếu ảnh, sai prompt, sai cài đặt), người dùng huỷ debugger.
3. Lệnh tự kiểm tra bộ chọn: mở tab Flow, xác nhận tìm thấy các nút cần thiết mà không bấm Tạo.
4. Chuyển dashboard React từ `flowkit/dashboard`, gộp review board vào.
5. Statusline.

## Tiêu chí hoàn thành
Chạy `sw-pipeline` cho project mẫu từ đầu tới cuối chỉ bằng skill.
