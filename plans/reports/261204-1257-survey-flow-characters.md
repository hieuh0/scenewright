# Khảo sát mục Characters của Flow (04/12/2026, 13:00–13:10)

Cách làm: selfcheck có thêm chế độ khảo sát (`POST /selfcheck {"open": [...]}`, commit c256d60). Extension bấm đúng tên các mục được chỉ định rồi đọc lại trang. Nó không bấm Generate, Done, Create, Delete, Upload hay Download, và không tạo hoặc xoá gì trên Flow. Không tốn credit. Suốt buổi Flow không đưa ra cảnh báo nào.

## Đã thấy

| Bước | Kết quả |
|------|---------|
| Đọc tab lúc bắt đầu | Tab đang ở `/project/<id>/character`, trang tạo nhân vật. Ô soạn "Describe your character…", nút `Format`, `Select model family`, `Start generation`, `upload Upload`, `add Add from project`, `Done`, `Go back` |
| 6 kiểu nhân vật có sẵn | The Eccentric, The Professional, The Wildcard, The Familiar, The Wicked, The Fantastical. Mỗi kiểu là một nút có ảnh 96x96, có lẽ để điền sẵn mô tả |
| Mở `Select model family` | Nano Banana Pro, Nano Banana 2 Lite, Nano Banana 2.1. Đều là model ảnh, nên theo bảng giá người dùng đưa thì không tốn credit |
| Bấm `Format` | Không mở ra gì khi bấm bằng sự kiện của script. Chưa biết bên trong có gì |
| Về project, bấm `accessibility_new Characters` (thanh bên) | Vào thẳng trang tạo nhân vật, vì project chưa có nhân vật nào |
| Mở `add Add from project` | Hộp "Select media" có tab Images, Uploads, nút Upload media, ô Search assets và danh sách ảnh của project (ví dụ "Girl in yellow raincoat", "Small red fox standing"). Như vậy có thể tạo nhân vật từ ảnh tham chiếu đã có |
| Kết thúc | Bấm `Go back` hai lần, tab về lại lưới project |

Thanh bên project có: All media, Images, Videos, Characters, Scenes, Uploads, Library, Tools, Trash. Hộp chọn nguyên liệu ở ô soạn chính có các tab Characters, Avatars, Voices (thấy từ buổi nghiệm thu sáng nay).

## Chưa biết, cần tạo thử một nhân vật mới trả lời được

- Bấm `Start generation` trên trang này sinh ra những gì: một ảnh, nhiều góc nhìn, hay một "nhân vật" có mã riêng.
- `Done` lưu nhân vật thành loại tài nguyên nào, tên lấy từ đâu, và nó có xuất hiện ở tab Characters của hộp chọn nguyên liệu hay không.
- Gắn một nhân vật vào ảnh hoặc video có giữ nhân vật nhất quán hơn ảnh tham chiếu thường không. Có gắn được giọng nói (Voices) cho video Omni không.
- `Format` chứa những lựa chọn gì, có lẽ là khổ ảnh.
