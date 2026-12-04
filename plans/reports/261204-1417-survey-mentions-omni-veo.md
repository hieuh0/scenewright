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

## Chạy thật với mention (14:30–14:35)

Sau khi khảo sát, đã làm thêm:
- Driver gõ `@<tên>` thành mention của Flow. Nhân vật nào không được nhắc trong prompt thì vẫn gắn bằng thẻ Ingredient.
- Veo 3.1 Lite dùng được chế độ tham chiếu và nhân vật. Model này không có nút độ phân giải hay thanh độ dài, video luôn dài 8 giây.
- Danh mục model chỉ còn những model Flow tiếp tục hỗ trợ (commit 23f3c07).

Scene mới "Mai and Bim on lighthouse steps…" (ảnh miễn phí). `video_prompt` ghi `@Mai points … "Bim, look! The fishing boats are coming home." @Bim wags his tail …: "Then let us light the lamp, Mai!"`. Chế độ tham chiếu, khổ dọc, 8 giây.

| | Veo 3.1 - Lite (khoảng 10 credit) | Omni 1.2 Flash (khoảng 24 credit) |
|---|---|---|
| Kết quả | Đạt ngay lần đầu, khoảng 1,5 phút | Đạt ngay lần đầu, khoảng 1,5 phút |
| Kích thước | 720x1280, 7,92 giây, có tiếng | 720x1280, 8,0 giây, có tiếng |
| Lời thoại (whisper) | "Bim, look, the fishing boats are coming home! Then let us light the lamp, Mai!" | "Bim, look! The fishing boats are coming home. Then let us light the lamp, Mai." |
| Ngoại hình | Mai và Bim đúng như nhân vật | Mai và Bim đúng như nhân vật |
| Cao độ trung vị: Mai / Bim | 356 / 340 Hz, gần như cùng một giọng | 308 / 232 Hz, hai giọng khác hẳn nhau |

Lần chạy Omni lúc 13:59 không dùng mention: Mai 390 Hz, Bim 281 Hz.

### Kết luận
- Cả hai model đều nhận mention và giữ đúng ngoại hình nhân vật.
- Omni 1.2 Flash cho mỗi nhân vật một giọng riêng, ổn định qua hai lần chạy (Bim luôn thấp hơn Mai rõ rệt).
- Veo 3.1 Lite đọc đúng lời thoại, nhưng giọng Mai và Bim gần như trùng nhau. Có thể Veo không dùng giọng đã gán cho nhân vật. Đo cao độ chỉ là gợi ý, người dùng nên nghe để xác nhận.
- Đã tốn khoảng 34 credit.

File: `video-81f2b2cb-fdb8dfb9.mp4` (Veo), `video-81f2b2cb-81f1f282.mp4` (Omni), trong `~/.scenewright/output/lighthouse_fox_e92c309e/`.

## Mention ở mọi chế độ (14:47–15:10)

Khảo sát giao diện, không tốn credit:

| Nơi dùng | "@" mở hộp chọn nhân vật | Chèn mention | Tự thêm thẻ Ingredient |
|---|---|---|---|
| Ảnh (Nano Banana 2.1) | Có | Có | Có |
| Sửa ảnh (trang `/edit`) | Có | Có | (thẻ Ingredient của ảnh gốc vẫn còn) |
| Video Ingredients (Omni 1.2 Flash, Veo 3.1 Lite) | Có | Có | Có |
| Video Frames (Omni 1.2 Flash, Veo 3.1 Lite) | Có | Có | Không. Chế độ này không có nút Add ingredients |
| Video Frames, đã gắn cả khung Start và End (Veo 3.1 Lite) | Có | Có. Hộp chọn tự đóng sau khi chọn, hai khung vẫn giữ nguyên | Không |
| Flow Agent | Có | Có | Có |

Chạy thật (ảnh miễn phí), Ep 4 và Ep 5:
- Ảnh dọc bằng `click`, prompt chỉ có `@Mai`/`@Bim`, `character_names` để trống: **đạt** 4/4, Mai và Bim đúng nhân vật dù không có ảnh tham chiếu nào.
- Lô 2 ảnh ngang qua Flow Agent, tin nhắn có mention: **đạt** 2/2, đối chiếu khớp, đúng nhân vật. Trong ô chat của Agent, mention hiện thành thẻ "Mai" và "Bim".
- Sửa ảnh scene 2 bằng "@Bim now wears a small red knitted scarf, everything else unchanged": Flow **vẽ lại ảnh mới chỉ có Bim** trong rừng, mất Mai và bãi biển. Vì vậy driver không dùng mention cho ảnh sửa nữa: tên được gõ thành chữ thường. Ảnh sửa vẫn giữ tiêu đề của ảnh gốc, nên khung cuối bị trùng tên và server chặn đúng.
- Video Veo 3.1 Lite nối khung "Mai throwing stick to Bim" sang "Bim holding stick Mai petting", có mention Bim và Mai: **OUT_OF_CREDITS**, không gửi gì. Phần trả lời của Agent lúc 14:59 đã báo "You're out of Google Flow credits", và nút Generate được thay bằng "Insufficient credits warning". Driver giờ dừng mọi job tốn credit trước khi gửi.

Chưa làm được: tạo thật video khung đầu nối khung cuối có mention. Phải chờ tài khoản được nạp lại credit (khoảng 10 credit với Veo 3.1 Lite).
