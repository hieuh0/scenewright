# Chạy lại issue #3 từ đầu trên Flow thật (10/12/2026, 08:50–09:40)

Yêu cầu: dùng các kỹ năng liên quan để chạy lại issue #3 và kiểm chứng; ghi nhật ký lỗi; lỗi ở đâu thì sửa luôn. Người dùng chọn: tạo project mới và chạy lại từ đầu, chạy đủ B và C, giữ khoảng nghỉ 20–45 giây giữa 2 lần gửi.

Project Scenewright "Issue 3 Retest" `fac868e2-8306-45cc-8dc8-f0b62e0fd27f`, project Flow `f15eee56-488c-43cb-b352-d09e9d147c51`, video dọc "Paper Boat" `3359890d-19d4-44bd-ae9c-9f229189927c` có 8 cảnh. Sao lưu DB trước khi chạy: `~/.scenewright/backups/scenewright-261210-0855-before-issue3-retest.db`. Suốt buổi Flow không đưa ra cảnh báo nào, hàng đợi không dừng lần nào.

## Kết quả nhanh

| Bước | Kết quả |
|---|---|
| Typecheck, lint, test trước khi chạy | Đạt (586 test) |
| A. Khởi động lại server bản mới | Đạt, sau khi sửa **lỗi 5** (bão poll selfcheck) |
| Tạo project Scenewright và project Flow | Đạt, sau khi sửa **lỗi 6** (Flow không lưu tiêu đề project) |
| Nhân vật Linh, Bao có giọng riêng, Portrait và Body | Đạt (Linh `37a2185d`, Bao `07cec55b`) |
| Ảnh tham chiếu Lotus Garden | Đạt; 2 nhân vật được bỏ qua đúng. Lỗi 1 cũ không xuất hiện lại |
| C3. 8 ảnh cảnh Nano Banana 2.1 cùng lúc | 7/8 đạt lần đầu, ảnh còn lại đạt sau khi sửa **lỗi 7** (`@Bao's`). Không có `ASSET_NOT_FOUND` của lỗi 2 |
| Video `first_last` Veo 3.1 Lite (cảnh 0 → 1) | Đạt: khung đầu và khung cuối khớp ảnh |
| Video `reference` Veo cảnh 2, Omni cảnh 3 | Veo đạt. Omni đạt sau khi sửa **lỗi 8** (video trùng tiêu đề ảnh) |
| C1. 4 video Omni, 4 lời thoại khác nhau | Đạt: mỗi job nhận đúng video của nó |
| C2 + C5 + B. Tạo lại cùng prompt: 2 Veo + 2 Omni, 2 lệnh liên tiếp | Đạt: cả 4 job nhận media id mới, file mới, lời thoại đúng. **Lỗi 4 đã được kiểm chứng trên Flow thật** |
| C4. Ô lỗi của Flow giữa chừng | Không gặp tự nhiên trong buổi này |
| C6. Cảnh báo của Flow | Không có |
| `next_dispatch_at` khi job bị giữ vì luật 15 phút | Đã sửa (**lỗi 9**); có test, chưa gặp lại trên Flow thật |

Cuốn chiếu: với khoảng nghỉ 20–45 giây, lúc đông nhất có 2 video (hoặc 2 ảnh) render cùng lúc. Kết quả này đúng như dự đoán trong issue: mỗi video render khoảng 50–80 giây, nên chưa bao giờ đạt 4 luồng. Trường hợp 4 luồng cần hạ khoảng nghỉ, và người dùng đã chọn không hạ.

Credit: khoảng 208. Vòng 1 gồm 2 Veo và 1 Omni (44). C1 gồm 4 Omni (96). C2, C5 và B gồm 2 Veo và 2 Omni (68). Lần Omni lỗi `ASSET_NOT_FOUND` dừng trước khi gửi, nên không tốn credit.

## Diễn biến

| Giờ | Việc | Kết quả |
|---|---|---|
| 08:50 | Typecheck, lint, test, build | Đạt: shared 33, dashboard 18, extension 211, server 324 |
| 08:55 | Dừng server cũ (PID 90203), sao lưu DB, chạy server mới | Server chạy nhưng extension không kết nối. Người dùng tải lại extension và mở tab Flow |
| 09:00 | Extension kết nối | **Lỗi 5**: khoảng 4.500 lần `GET /selfcheck/next` mỗi giây trong khoảng 9 giây (33.849 request) |
| 09:02 | Sửa lỗi 5, khởi động lại server | Khoảng 35 giây chỉ có 2 lần poll |
| 09:03 | Tạo project Flow | **Lỗi 6** `NOT_ACCEPTED`: project `39291d4e` được tạo nhưng vẫn mang tên "Dec 10 - 09:03" |
| 09:06 | Chạy lại sau khi sửa lỗi 6 | Đạt (`f15eee56`, tiêu đề "Issue 3 Retest") |
| 09:07–09:11 | Linh và Bao, có Portrait và Body | Đạt, khoảng 2 phút mỗi nhân vật |
| 09:12 | Ảnh tham chiếu Lotus Garden | Đạt (`84a6ea48`) |
| 09:12–09:18 | 8 ảnh cảnh (C3) | 7 ảnh đạt. Cảnh 5 **lỗi 7** `PREPARE_FAILED`: ô soạn ghi "Bao 's hands" |
| 09:22 | Chạy lại cảnh 5 sau khi sửa lỗi 7 | Đạt (`e579d6d5`). Cả 8 ảnh đúng nhân vật và đúng cảnh |
| 09:22–09:24 | `first_last` Veo cảnh 0, `reference` Veo cảnh 2, `reference` Omni cảnh 3 | 2 video Veo đạt. Omni **lỗi 8** `ASSET_NOT_FOUND` "Two people holding paper boat: expected 1 match, found 2" |
| 09:25 | Chạy lại Omni sau khi sửa extension | Server từ chối trước khi gửi: "is shared with another image". Đây là cùng lỗi 8 ở phía server |
| 09:28 | Chạy lại sau khi sửa server | Đạt (`1d8b54e1`) |
| 09:28–09:32 | C1: 4 Omni cho cảnh 4–7, một lệnh | 4/4 đạt, có lúc 2 video render cùng lúc |
| 09:33–09:37 | C2, C5, B: `force` Veo cho cảnh 4 và 5, rồi ngay sau đó `force` Omni cho cảnh 6 và 7 | 4/4 đạt, media id mới, có lúc 2 video render cùng lúc |

## Kiểm tra video

Chép lời bằng whisper.cpp (`ggml-large-v3-turbo`). Mọi video đều 720x1280, dài 7,9–8,0 giây.

| Cảnh | Model | Media id | Lời thoại |
|---|---|---|---|
| 0 → 1 | Veo `first_last` | `5696e81a` | Không có lời thoại, đúng như prompt. Khung đầu khớp ảnh cảnh 0, khung cuối khớp ảnh cảnh 1 |
| 2 | Veo | `fecbeba5` | Đúng từng chữ |
| 3 | Omni | `1d8b54e1` | Đúng từng chữ |
| 4 | Omni → Veo (tạo lại) | `9ee8b383` → `0b16c921` | Đúng ở cả 2 lần |
| 5 | Omni → Veo (tạo lại) | `818105b9` → `f5b303c3` | Đúng ở cả 2 lần |
| 6 | Omni → Omni (tạo lại) | `6401af8d` → `66a8dce7` | Đúng ở cả 2 lần |
| 7 | Omni → Omni (tạo lại) | `3be3c44c` → `2b244972` | Đúng ở cả 2 lần |

Cả 4 video tạo lại có md5 khác file cũ của cảnh đó, và không trùng file của bất kỳ cảnh nào khác. Video Veo tạo lại cho cảnh 4 làm Bao mất kính và đổi áo, đúng như ghi chú ngày 09/12 trong `skills/sw-gen-videos.md` (lời thoại nên dùng Omni).

## Lỗi và cách sửa

Mỗi lỗi có test mới. Từng test đều lỗi khi tạm bỏ phần sửa và đạt khi có phần sửa.

5. **Bão poll selfcheck khi extension tải lại.** Server chỉ giữ tối đa 4 long-poll `GET /selfcheck/next`, và chỉ trả chỗ khi hết 25 giây, kể cả khi kết nối đã đóng. Khi extension tải lại, các long-poll của service worker cũ vẫn chiếm đủ 4 chỗ. Poller mới nhận 204 tức thì, coi đó là "idle" và gọi lại ngay không nghỉ. Sửa ở 2 phía:
   - Server: `SelfCheckStore.next()` nhận `AbortSignal`; route bỏ waiter khi kết nối đóng (`reply.raw` `close`).
   - Extension: nếu một lần "idle" trả về trong chưa đầy 1 giây, `SelfCheckPoller` nghỉ 5 giây.
   - Test: server "gives a waiting place back as soon as its caller goes away"; extension "pauses after an idle answer that came back at once…" và "asks again at once after a long poll the server held…". Đã kiểm chứng trên server thật.
6. **Flow không lưu tiêu đề project mới.** Ô "Editable text" giữ chữ "Issue 3 Retest", nhưng các sự kiện giả (Enter, blur) không còn làm Flow lưu. Sửa trong `project-driver.ts`: lần thử đầu vẫn dùng sự kiện giả; nếu Flow không lưu, các lần sau focus ô tiêu đề và gửi một phím Enter thật (`host.realKey`, như agent-driver). Test "saves the title with a real Enter when Flow ignores the synthetic events". Đã kiểm chứng trên Flow thật.
7. **Mention đứng trước "'s" hoặc dấu câu.** Flow chèn một khoảng trắng sau chip mention, nên `@Bao's hands` hiện thành "Bao 's hands". Phép so sánh chặt coi đó là sai prompt. Trước đây lỗi bị che vì sau mention thường là dấu cách, và 2 khoảng trắng được gộp làm một. Sửa: thêm `promptForms()` vào `packages/shared/src/mentions.ts` (prompt gốc, prompt như hiển thị, và dạng có khoảng trắng sau mention). Hàm này được dùng ở bước kiểm tra ô soạn, bước tìm ô đang render, trang chi tiết và lượt thu. Test: shared "lists the forms Flow may show…", extension "accepts the space Flow puts after a mention chip…". Đã kiểm chứng trên Flow thật.
8. **Video trùng tiêu đề với ảnh.** Flow tự đặt tên video `first_last` của cảnh 0 là "Two people holding paper boat", trùng tên ảnh của cảnh 3. Tab "All" của hộp chọn (từ lần sửa lỗi 2) hiện cả ảnh lẫn video. Sửa ở 2 phía:
   - Extension `attachAsset`: ingredient và khung hình luôn là ảnh. Khi có nhiều mục cùng tên, driver chọn mục duy nhất có " Image", hoặc mục duy nhất không có " Video". Nếu vẫn còn nhiều mục, lỗi sẽ nêu tên các mục đó.
   - Server: `assetSharingTitle()` chỉ tính trùng tiêu đề giữa các ảnh (`kind = 'image'`).
   - Test: extension "picks the image when a video result carries the same title" và "still refuses two images with one title, and names them"; server "does not count a video that Flow gave an image's title…". Đã kiểm chứng trên Flow thật.
9. **`GET /queue` không cho biết job đang bị giữ vì luật 15 phút** (mục còn mở của issue). Khi job đầu hàng đợi bị chặn vì prompt trùng với một job đã bỏ chờ, coordinator ghi lại thời điểm hết chặn (`InFlightJobs.ghostUntil()`). `next_dispatch_at` lấy giá trị muộn hơn giữa thời điểm này và khoảng nghỉ giữa 2 lần gửi. Đã ghi vào `skills/reference/api.md`. Test: thêm kiểm tra vào "a cancelled or timed-out job keeps blocking overlapping prompts…". Chưa gặp lại trên Flow thật.

Sau khi sửa, typecheck và lint đạt; có 595 test, tất cả đều đạt (shared 34, dashboard 18, extension 217, server 326).

## Trạng thái để lại

- Server đang chạy bản mới nhất. Extension đã kết nối và nạp bản mới.
- Khoảng nghỉ vẫn là 20/45 giây và `max_in_flight` là 4; không đổi cấu hình.
- Project Flow thừa `39291d4e-4a03-4238-bbbb-dc47e261b066` ("Dec 10 - 09:03", trống) do lỗi 6 để lại trên Flow. Người dùng có thể xoá trong Flow.
- Project cũ "Voice Check E2E": job `5c545b6e` vẫn ghi `SUCCEEDED` với media sai `50b6f4da`. Buổi này chạy trên project mới nên chưa xử lý job đó.
- Thay đổi chưa commit, nằm chung với phần việc pipelined còn dở từ 08/12.

## Còn mở

- Chưa đạt 4 luồng thật với khoảng nghỉ 20–45 giây; muốn thấy 4 luồng phải tạm hạ khoảng nghỉ (người dùng quyết định).
- C4 (ô lỗi của Flow khi nhiều job đang render) chưa gặp tự nhiên. Phần sửa lỗi 3 mới chỉ được kiểm chứng bằng test.
- Ô soạn vẫn hiện model "Nano Banana 3", nhưng danh mục model của Scenewright chưa có model này.
- Chưa biết lý do Flow từ chối lần Omni đầu (`59cff9b5`) trong buổi 09/12; buổi này không gặp lại.
