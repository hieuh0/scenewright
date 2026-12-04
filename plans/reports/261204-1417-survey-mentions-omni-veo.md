# Khảo sát mention (@) trong ô prompt: Omni 1.2 Flash và Veo 3.1 Lite (04/12/2026, 14:20–14:30)

Cách làm: survey của selfcheck có thêm bước `type:<chữ>` (gõ vào ô prompt, không bao giờ gửi) và `key:Escape`. Inventory có thêm `composer_outline`, tức cấu trúc của ô prompt. Không bấm Generate, không tốn credit, Flow không cảnh báo gì.

## Kết quả

| Bước | Omni 1.2 Flash | Veo 3.1 - Lite |
|------|----------------|----------------|
| Cài đặt (Video, Ingredients, 9:16) | Có 360p/720p, Length 8 giây, 24 credit | Không có tuỳ chọn độ phân giải hay độ dài, 10 credit |
| Gõ "@" | Mở hộp chọn tài nguyên (tab All, Images, Videos, Voices, Characters, Avatars, Uploads). Có các mục "Mai Character" và "Bim Character" | Giống hệt Omni |
| Chọn "Mai Character", rồi "Add to prompt" | Chèn mention ngay trong câu: `<span data-mention-id="253b48d0-…" data-reference-type="entity" contenteditable="false">Mai</span>`, đồng thời thêm một thẻ "Ingredient" | Giống hệt Omni |
| "Add ingredients to the prompt box", chọn Bim | Chỉ thêm thẻ "Ingredient" bên ngoài câu, không có mention | (không thử) |
| "Clear prompt" | Xoá cả mention lẫn mọi thẻ Ingredient | (như Omni) |

`data-mention-id` chính là mã nhân vật Flow (`flow_character.flow_character_id` mà server đã lưu).

Danh sách model video hôm nay: Omni 1.2 Flash, Omni 1.1 Flash, Veo 3.1 - Lite, Veo 3.1 - Fast, Veo 3.1 - Quality. Ba model Omni 1.1 Flash, Veo 3.1 - Fast và Veo 3.1 - Quality ghi "Leaving Dec 7".

## Kết luận
- Cả hai model đều nhận nhân vật theo hai cách: thẻ Ingredient (cách driver đang dùng) hoặc mention "@" ngay trong câu. Mention vừa thêm thẻ Ingredient, vừa đánh dấu đúng vị trí nhân vật trong câu, nên câu thoại gắn chặt với đúng người nói.
- Giao diện chưa cho biết Veo 3.1 Lite có dùng **giọng** của nhân vật hay không. Chỉ có cách tạo thật một video (khoảng 10 credit) mới biết.
- Câu hỏi còn mở từ buổi nghiệm thu sáng nay đã có lời đáp: "Clear prompt" có xoá nguyên liệu.
