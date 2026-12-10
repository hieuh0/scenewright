# Upload ảnh từ dashboard và tạo nhân vật từ ảnh trên Flow thật (10/12/2026, 10:26–11:50)

Yêu cầu: dashboard có nút upload ảnh cho nhân vật và cho cảnh; bước tạo nhân vật chọn được ảnh, không cần prompt; dùng Codex tạo 2 ảnh (chân dung và body) để test.

Project Scenewright "Upload Image Test" `dd65af2d-5168-4073-b956-5fc11f772892`, project Flow `53d7ff22-6171-436f-a311-47912152e588`, video "Lan on the beach" có 1 cảnh. Ảnh test do Codex tạo (1024×1536): chân dung và toàn thân của cùng một cô gái làng chài. Branch `feat/dashboard-image-upload`.

## Kết quả nhanh

| Bước | Kết quả |
|---|---|
| Upload ảnh chân dung làm ảnh tham chiếu (API) | Đạt sau khi sửa **lỗi 1** (popup quyền sử dụng ảnh) |
| Upload ảnh toàn thân làm ảnh cảnh (API) | Đạt |
| Nút "Upload image" và "Upload scene image" trên dashboard | Đạt sau khi sửa **lỗi 2** (ô ảnh tạm) |
| Tạo nhân vật từ ảnh chân dung và ảnh body trên dashboard | Đạt sau khi làm lại theo **phát hiện 3**: Flow character "Lan Upload" `44f49ec8` có Portrait và Body đúng hai ảnh đã chọn, giọng kore |
| Một lần upload ảnh cảnh báo hết giờ dù ảnh đã lên Flow | Chưa tái hiện; đã thêm thông tin chẩn đoán vào lỗi hết giờ |

## Lỗi và phát hiện

1. **Popup "Rights to use this image".** Flow giữ file upload cho tới khi người dùng xác nhận; job upload hết giờ sau 10 phút. Sửa: extension bấm nút xác nhận của popup sau khi đưa file vào (`FlowPage.confirmUploadRights`).
2. **Ô ảnh tạm khi upload.** Lúc file còn đang tải lên, Flow hiện ô có mã tạm, bấm vào không mở trang chi tiết; sau đó Flow thay bằng ô có mã thật. Extension bấm ô tạm và báo `Detail page ... did not open`. Sửa: job upload bỏ qua ô không mở được và chờ ô thật.
3. **Trang tạo nhân vật có Upload riêng.** Trang New character có ba cách: mô tả bằng prompt (Nano Banana 3), Upload, Add from project. Ô Body ("Create body") cũng có Upload và Add from project, hoặc prompt "Describe body and outfit". Bấm Upload thì Flow thêm một `input[type=file]` (nhận `.png,.jpg,.jpeg,.webp,.gif,.heif,.heic`) vào trang rồi click nó; script không có thao tác người dùng nên không mở hộp thoại, extension đưa file thẳng vào ô đó. Cách cũ (upload vào project rồi Add from project, ô Body vẫn để Flow vẽ) được thay bằng upload thẳng ảnh chân dung và ảnh body trên trang nhân vật.
4. **Nhân vật nháp chưa lưu.** Nhân vật nháp tạo lúc khảo sát xuất hiện trong project dưới tên "Untitled character" vài phút sau mới được liệt kê; lần discard đầu (gọi ngay) không tìm thấy thẻ, lần sau đạt.

## Ghi chú

- Lần upload trên trang nhân vật không hiện popup quyền sử dụng ảnh; có lẽ Flow chỉ hỏi một lần mỗi phiên. Extension vẫn xác nhận nếu popup hiện.
- Sau khi reload extension bằng tay, tab Flow đang mở giữ content script cũ và job đứng ở `CLAIMED` cho tới khi tải lại tab. Khi server yêu cầu reload (bản build trên đĩa mới hơn), extension tự tải lại tab Flow.
