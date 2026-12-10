# Chạy thật toàn bộ quy trình trên tài khoản Flow mới (09/12/2026, 21:15–22:10)

Yêu cầu: chạy lại từ đầu trên tài khoản mới: tạo project, tạo nhân vật có giọng, ảnh body và chân dung, ảnh nền có nhân vật, video có nhân vật bằng Veo 3.1 Lite và Omni 1.2 Flash (gán đúng giọng nhân vật), video có ảnh đầu và ảnh cuối. Gặp lỗi thì sửa.

Project Scenewright "Voice Check E2E" (`e0e73a3c`), project Flow `5cff94ad` (do extension tạo), video dọc "Paper Boat" (`92faa0b3`) có 4 cảnh. Sao lưu DB trước khi chạy: `~/.scenewright/backups/scenewright-261209-2125-before-e2e-new-account.db`. Suốt buổi Flow không đưa ra cảnh báo nào.

Nhân vật:
- Linh: cô gái 25 tuổi, giọng gốc Autonoe, kiểu diễn "Bright, warm young woman…", nên Flow lưu thành giọng riêng "Linh voice".
- Bao: ông 75 tuổi, giọng gốc Charon, kiểu diễn "Deep, slow, gravelly old man voice…", nên Flow lưu thành "Bao voice".
- Địa điểm: Lotus Garden.

## Quy trình đã chạy (API)

1. `POST /projects` (kèm `entities`: 2 nhân vật có `personality`, `flow_voice`, `voice_style`, và 1 địa điểm), rồi `PUT /active-project`.
2. `POST /projects/:id/flow-project` (`title`): extension tạo project Flow và tự liên kết.
3. `POST /projects/:id/flow-characters` với `{"views":["portrait","body"]}`: Flow vẽ nhân vật từ mô tả, đặt tên, tính cách, giọng riêng, rồi làm Portrait và Body.
4. `POST /projects/:id/reference-images` (`click`): chỉ làm ảnh cho địa điểm. Hai nhân vật được bỏ qua đúng, vì đã có nhân vật Flow.
5. `POST /videos/:id/scenes` ×4, trong `image_prompt` có `@Linh`, `@Bao`, và `character_names` gồm cả "Lotus Garden".
6. `POST /videos/:id/scene-images` (`VERTICAL`, `click`).
7. `POST /videos/:id/scene-videos`:
   - `first_last` + Veo 3.1 Lite cho cảnh 0, chạy sang ảnh của cảnh 1, dùng `transition_prompt` có mention.
   - `reference` + Veo cho cảnh 2, `reference` + Omni cho cảnh 3, `video_prompt` có lời thoại gắn `@Linh`/`@Bao`.
   - Sau đó đổi model giữa 2 cảnh (`force`) để so sánh trên cùng prompt.

## Diễn biến

| Giờ | Việc | Kết quả |
|---|---|---|
| 21:16 | Selfcheck | Tab nhảy về project cũ của tài khoản cũ và bị 404. Đúng như dự kiến |
| 21:17 | Tạo project Flow | **Đạt**, khoảng 30 giây (`5cff94ad`) |
| 21:18–21:22 | Linh và Bao, có Portrait và Body | **Đạt** cả 2: Linh `a47365ec` khoảng 90 giây, Bao `b7e848ee` khoảng 100 giây. Đã mở trang nhân vật (chỉ đọc) để kiểm tra: đúng tên và tính cách; giọng hiện "Linh voice …" và "Bao voice …" đúng kiểu diễn; có ô Portrait và Body |
| 21:22 | Ảnh tham chiếu Lotus Garden | **Lỗi 1** `PREPARE_FAILED` "Flow Agent button not found" |
| 21:25 | Chạy lại sau khi sửa lỗi 1 | **Đạt** (`ref-84231dba-4cdc8bb4.jpg`) |
| 21:27 | 4 ảnh cảnh | 2 ảnh đạt, 2 ảnh **lỗi 2** `ASSET_NOT_FOUND` "Lotus pond garden with bridge" |
| 21:31 | Chạy lại 2 ảnh lỗi sau khi sửa lỗi 2 | **Đạt** cả 2, chạy nối tiếp trên cùng trang. Cả 4 ảnh đúng nhân vật (Linh kẹp tóc vàng, áo xanh; Bao đeo kính, mang nón lá) trong vườn sen |
| 21:33–21:35 | Video first_last bằng Veo | **Đạt**: 720x1280, 7,9 giây. Khung đầu khớp ảnh cảnh 0, khung cuối khớp ảnh cảnh 1 (thuyền giấy trên mặt nước). Không có lời thoại như prompt yêu cầu, nhưng Veo tự thêm nhạc |
| 21:34–21:35 | Video lời thoại bằng Veo (cảnh 2) | **Đạt**: lời thoại đúng từng chữ. Nhưng Bao mặc áo xám, không kính, không nón |
| 21:35–21:45 | Video lời thoại bằng Omni (cảnh 3) | **Lỗi 3**: Flow từ chối (ô `flow-error-tile`), nhưng extension vẫn coi là "đang render" suốt 10 phút. Server báo `TIMEOUT` |
| 21:47 | Chạy lại sau khi sửa lỗi 3 | Server giữ prompt đó 15 phút sau khi job hết giờ (luật `GHOST_MS`, tránh lấy nhầm kết quả muộn). Job được gửi lúc 22:00 |
| 22:00–22:01 | Omni cảnh 3 | **Đạt**, khoảng 70 giây: 720x1280, 8,0 giây. Lời thoại đúng, Bao giọng trầm, cả 2 đúng ngoại hình |
| 22:02–22:03 | Đổi model: Omni cảnh 2, Veo cảnh 3 | Omni cảnh 2 **đạt**. Veo cảnh 3 **lỗi 4**: job nhận nhầm video Omni cũ cùng prompt (`50b6f4da`) |

## Giọng nhân vật

Đo bằng whisper (chép lời) và cao độ trung vị của từng câu:

| Video | Linh | Bao | Ngoại hình |
|---|---|---|---|
| Veo 3.1 Lite, cảnh 2 (`video-cad4b315-5251b0b1.mp4`) | 330 Hz | 200–235 Hz | Bao sai áo, mất kính và nón |
| Omni 1.2 Flash, cảnh 2, cùng prompt (`video-cad4b315-5db4fc48.mp4`) | 327 Hz | 154 Hz | Đúng cả 2 |
| Omni 1.2 Flash, cảnh 3 (`video-171175e9-50b6f4da.mp4`) | 308 Hz | 120 Hz | Đúng cả 2 |

Lời thoại của cả 3 video đều đúng từng chữ. Omni cho Bao giọng trầm đúng như "Bao voice", ổn định qua 2 cảnh. Veo có tách được 2 giọng, nhưng giọng Bao cao hơn hẳn và Bao còn lệch ngoại hình. Điều này khớp với buổi 04/12: Veo 3.1 Lite không dùng giọng đã gán cho nhân vật. Đã ghi vào `skills/sw-gen-videos.md`: lời thoại dùng Omni 1.2 Flash. Đo cao độ chỉ là gợi ý; người dùng nên nghe thử.

## Lỗi và cách sửa

1. **Bảng Agent mở sẵn ở project mới.** Tài khoản mới mở project với Flow Agent là bảng bên, có nút "Close" và "Agent settings", mà không có nút "Flow Agent". Sửa: `setAgentPanel(false)` bấm "Close" của bảng đó (chỉ nút "Close" nằm chung khung với "Open session history"), rồi tắt Agent bằng nút "Flow Agent" vừa hiện lại. Đã kiểm tra bằng survey: sau 2 bước, ô soạn thường và nút Settings hiện lại. Thêm label `agentPanelClose`. Test: `click-driver.test.ts` "closes the Agent side panel…".
2. **Hộp chọn mở lại ở tab dùng lần trước.** Job gắn ảnh địa điểm, rồi gõ mention `@Linh`/`@Bao` (việc này chuyển hộp chọn sang tab Characters). Job sau trên cùng trang mở lại hộp chọn vẫn ở tab Characters, nên không thấy ảnh. Chỉ các job chạy trên trang vừa tải mới đạt, nên lỗi xen kẽ. Sửa: tài nguyên không phải nhân vật được tìm ở tab "All". Thêm label `pickerAllTab`; trang giả trong test nhớ tab như Flow. Test "looks for an image under the All tab…".
3. **Ô lỗi của Flow bị coi là đang render.** Ô `flow-error-tile` không chứa chữ "Failed" và không có ảnh, nên trước đây được tính là "đang render". Sửa: `failureIn()` coi mọi ô chứa `flow-error-tile` là đã lỗi, lấy chữ trên ô làm lý do. `pendingResultIds()` dùng cùng cách. Test `collect-driver.test.ts` "reports Flow's error tile…".
4. **Video tạo lại cùng prompt nhận nhầm video cũ.** Ô video không có media id. Khoá của ô dựa trên tiêu đề và vị trí giữa các ô cùng tiêu đề. Khi có video mới cùng tiêu đề, các khoá bị dời: dữ liệu `known_media_ids` cho thấy khoá `0a24cd5f` chuyển từ ô lỗi sang video Omni. Thêm vào đó, việc so prompt không phân biệt được 2 kết quả cùng prompt. Sửa ở 2 phía:
   - Server: `skip_ids` của lượt thu có thêm media id mà các job xong của project đã nhận (`takenMediaIds`). `onDownloaded` từ chối kết quả đã thuộc job khác: job vẫn chờ kết quả của chính nó; job ngoài lượt thu thì bị đánh lỗi.
   - Extension: một media id nằm trong `skip_ids` không bao giờ được giao cho job, ở cả 2 đường (ô giữ lúc gửi và so prompt). Các ô video cùng tiêu đề (`ambiguousTileIds()`) luôn được mở để xem, bất kể khoá. Ô lỗi cùng tiêu đề thì bỏ qua, vì không mở được và không thuộc job nào.
   - Test: server "never gives a result another job already has…"; extension "gives a regenerated scene its own video…" và "leaves a failed tile of the same title alone…".

Mọi test mới đều lỗi khi bỏ phần sửa tương ứng. Typecheck và lint đạt; có 586 test, tất cả đều đạt (shared 33, dashboard 18, extension 211, server 324).

## Credit

Khoảng 78 credit: Veo ×3 (30) và Omni đạt ×2 (48). Lần Omni bị Flow từ chối có lẽ không tính phí, nhưng chưa xác nhận được.

## Trạng thái để lại

- **Server đang chạy bản cũ.** Đã build bản mới (lỗi 4 cần cả server lẫn extension). Lệnh dừng server bị chế độ tự động chặn, nên phải khởi động lại tay. Extension tự nạp bản mới.
- Job `5c545b6e` (Veo cảnh 3) đang ghi `SUCCEEDED` với video Omni `50b6f4da`, tức là sai. Video Veo thật của cảnh 3 vẫn nằm trên Flow, chưa tải về. File của cảnh 3 hiện là video Omni, đúng nội dung của cảnh.
- Thay đổi chưa commit, nằm chung với phần việc pipelined còn dở từ 08/12.

## Còn mở

- Chưa biết lý do Flow từ chối lần Omni đầu (`59cff9b5`). Lần chạy lại với cùng prompt thì đạt.
- Ô soạn của tài khoản mới hiện model "Nano Banana 3", nhưng danh mục model của Scenewright chưa có. Ảnh vẫn chạy bằng Nano Banana 2.1.
- `GET /queue` không cho biết job đang chờ vì luật 15 phút (`next_dispatch_at` là `null`).
- Cách sửa lỗi 4 chỉ có trên test. Chưa chạy thật lại cảnh "tạo lại cùng prompt" sau khi khởi động lại server (khoảng 10 credit với Veo).
