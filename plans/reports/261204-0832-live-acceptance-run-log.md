# Nhật ký nghiệm thu live trên Flow (04/12/2026)

Checklist: [live-acceptance-checklist.md](../261203-2154-scenewright-port/live-acceptance-checklist.md).
Server: `node apps/server/dist/index.js`, cổng 8787, database mới `~/.scenewright/scenewright.db`.
Chrome Profile 6, extension nạp unpacked từ `apps/extension/dist`.

## Chuẩn bị

| Giờ | Bước | Kết quả |
|---|---|---|
| 08:28 | Khởi động server | **Lỗi, đã sửa.** `dist/db/migrations` còn file migration cũ (003-flowkit-import, 004/005 trước khi đánh số lại), server từ chối chạy vì trùng số. Sửa: build xoá `dist` trước (commit `f329f0d`). Chạy lại: `GET /health` ok |
| 08:33 | Ghép cặp extension | Server thấy một ID chưa xác minh `jmjokcmedeiaijdefmocblefkbeldaaa`. Đối chiếu với cấu hình Chrome (Profile 6): đúng extension nạp từ `apps/extension/dist`. Đã chạy `scenewright pair-extension jmjokcmedeiaijdefmocblefkbeldaaa` |
| 08:35 | Extension kết nối lại sau khi ghép | **Lỗi, đã sửa.** Extension không kết nối lại: sau vài lần bị từ chối, Chrome dừng service worker MV3 nên hẹn giờ kết nối lại không bao giờ chạy. Sửa: tab Flow gửi tin `wake` mỗi 25 giây, service worker khởi động lại và kết nối (commit `51f9aa1`). Cần nạp lại extension để có bản sửa |
| 08:37 | Extension kết nối (sau khi nạp lại) | `extension_connected: true` |
| 08:37 | `scenewright selfcheck` lần 1 | "The Flow tab cannot be reached; reload it". Tab Flow mở trước khi nạp lại extension nên còn content script cũ. Đây là hành vi đã biết của Chrome; thông báo lỗi chỉ đúng cách sửa. Cần tải lại tab Flow |
| 08:39 | Selfcheck sau khi tải lại tab Flow | Vẫn "cannot be reached". `dist/content.js` nạp được trong happy-dom (đăng ký listener, gửi `content-ready`), nên script không lỗi lúc tải. Giả thuyết: có nhiều tab Flow (nhiều cửa sổ), selfcheck chọn tab active của một cửa sổ khác còn content script cũ. Đã dừng vòng thử lại để tránh mở thêm tab |
| 08:43 | Selfcheck sau khi chỉ giữ một tab Flow | **Đạt.** Tab `flow.google.com/project/72da1ed2-…`, không có cảnh báo. Ô soạn prompt, Start generation, Settings trigger, Flow Agent, Add ingredients, Add media menu, More options: `found`. Các nút trong bảng settings, panel Agent, khung Start/End, menu Download: `not_shown` (selfcheck không mở bảng). Xác nhận giả thuyết: có nhiều tab Flow thì selfcheck có thể hỏi nhầm tab cũ (việc cần sửa, ghi ở cuối) |
| 08:46 | Cấu hình | `credit_cost_estimates`: ảnh Nano Banana 0 (miễn phí, theo người dùng), `Veo 3.1 - Lite` 10, `Omni 1.2 Flash` 24 (mức cao nhất người dùng nêu: 12 đến 24 tùy độ dài). Model mặc định: Nano Banana 2.1, Omni 1.2 Flash |
| 08:47 | Tạo project mẫu qua API | Project "Lighthouse Fox" (`e92c309e`), material `3d_pixar`: Mai (nhân vật), Bim (con cáo), Old Lighthouse (địa điểm). Video dọc `d4e5afcc`, 2 scene ROOT. Liên kết project Flow `72da1ed2-…` (project người dùng mở sẵn) |

## Phase 03b và 04: ảnh tham chiếu (driver `agent`)

| Giờ | Bước | Kết quả |
|---|---|---|
| 08:44 | Lô 3 ảnh tham chiếu bằng `agent` (Nano Banana 2.1) | **Lỗi.** Cả 3 job `PREPARE_FAILED: Prompt box: expected 1 match, found 0` ngay khi chuẩn bị (chưa gửi gì lên Flow, không tốn credit). Selfcheck lúc đó: `agent_panel_open: true`, nhưng `composerTextbox`, `settingsTrigger`, `agentPanelMarker` đều `missing`. Khi bật Flow Agent, ô soạn prompt không còn tên "What do you want to create?" như lúc thử ngày 03/12. Để đọc tên thật thay vì đoán, đã thêm vào selfcheck danh sách chỉ đọc gồm các ô nhập và tên nút đang hiển thị (`inventory`). Khởi động lại server, cần nạp lại extension và tab Flow |
| 08:50 | Selfcheck có `inventory`, panel Flow Agent mở | Ô nhập khi bật Agent: `div[role=textbox]` tên **"Describe your goal"**. Nút settings đổi thành **"Agent settings"**; "Open session history" không còn. Panel vẫn được nhận ra nhờ trạng thái nút Flow Agent. Sửa: nhãn ô prompt nhận cả "Describe your goal"; selfcheck không đòi Settings trigger khi Agent bật, mốc panel Agent thành tùy chọn; danh sách `inventory` bỏ nút tài khoản Google để không lưu tên người dùng. Cần nạp lại extension và tab Flow |
| 08:49 | Chạy lại 3 ảnh tham chiếu (`agent`) sau khi sửa nhãn | **Lần gửi thật đầu tiên.** Lô của Mai: extension gõ tin nhắn vào "Describe your goal", server ghi ý định gửi (08:49:44), extension nhấn Enter. Ngay sau đó Flow đổi tên ô nhập thành **"What’s next?"** (dấu nháy cong), extension không thấy ô nên báo `DOWNLOAD_FAILED`. Hai lô sau (Bim, hải đăng) `PREPARE_FAILED` vì cùng lý do. Selfcheck 08:53: chưa có ảnh nào trên lưới (`result_count: 0`). Sửa: nhãn ô prompt nhận thêm "What’s next?"; lỗi "không tìm thấy" giờ kèm tên các phần tử đang hiển thị. Không có cảnh báo Flow |
| 08:50 | Ghép lô | Lần đầu (08:44) Mai và Bim đi chung một lô (cùng 9:16), hải đăng (16:9) lô riêng: đúng thiết kế. Lần chạy lại tách 3 lô vì job thứ nhất được nhận trước khi hai job sau vào hàng đợi |
| 08:56 | Người dùng xác nhận trên Flow | Flow Agent **đã tạo ảnh Mai** (áo mưa vàng) từ tin nhắn 08:49. Gửi lô bằng Flow Agent hoạt động thật. Không tạo lại ảnh này |
| 08:57 | Selfcheck: lưới kết quả | `result_count: 0` dù đã có ảnh. Project chỉ có 3 link (`/project/<id>`, `/tools`, `/trash`), trang có 24 ảnh: thẻ kết quả không còn là link `/edit/<uuid>` (giao diện Flow mới có thanh bên All media, Images, Videos, Characters, Scenes). Extension chưa nhận diện và tải được kết quả. Đã thêm vào selfcheck mô tả thẻ ảnh (nguồn ảnh đã che token, alt, phần tử cha) để sửa cách nhận diện |
| 09:00 | Selfcheck: thẻ kết quả | Mỗi kết quả là `flow-grid-tile-container role="group" aria-label="<tiêu đề Flow>"` (ảnh Mai: "Girl in yellow raincoat"); ảnh nguồn `flow.google.com/asb/<token>`; không có link và không thấy mã media. Project Flow `72da1ed2` là project cũ, có sẵn khoảng 20 ảnh (Pip, Captain Mira…). Driver dựa trên mã media từ link `/edit/<uuid>` nên cần làm lại phần nhận diện kết quả. Đã thêm vào selfcheck sơ đồ thẻ (chỉ tên thẻ và thuộc tính) để thiết kế lại |
| 09:05 | Sơ đồ thẻ kết quả | Ảnh trong ô mang mã media ở `img[data-media-id]` (ảnh Mai: `8a9ad19e-7e29-45b1-b6df-ae81f8e15f70`); `aria-label` của `flow-grid-tile-container` là tiêu đề Flow. Sửa: đọc kết quả từ `data-media-id` (giữ cách cũ qua link `/edit/`), mở kết quả bằng ảnh trong ô, thẻ của kết quả là ô lưới; thêm test (146 test đạt) |
| 09:06 | Ảnh Mai đã gửi | Server không có cách đối soát lại một job đã gửi nhưng báo lỗi sau đó (`DOWNLOAD_FAILED`): chỉ có thể tạo lại. Với ảnh (miễn phí) chạy lại cả 3 ảnh tham chiếu và chấp nhận Flow có thêm một ảnh Mai. Việc cần sửa: `POST /jobs/:id/retry` cho job đã ghi ý định gửi phải đối soát thay vì gửi lại |
| 09:10 | Chạy lại 3 ảnh tham chiếu, Mai và Bim chung một lô | Selfcheck đếm 21 kết quả (đọc được `data-media-id`). Lô Mai+Bim (`d321c306`) gửi 09:10, lô hải đăng (`756ee8af`) gửi 09:11. Flow Agent tạo đủ 3 ảnh ("Girl wearing yellow raincoat", "Red fox standing against background", "Stripe lighthouse on coastal rocks"). Extension nhận ra ảnh mới, nhưng **mở trang chi tiết lỗi**: URL `/edit/<id>` mang mã khác với `data-media-id` của ô (`ee04021e…` mở ra `/edit/8b444756…`). Sửa: trang chi tiết được tính theo mã của ô đã bấm (kiểm thêm bằng `data-media-id` của ảnh lớn nhất nếu có). Thêm `POST /batches/:id/reconcile` và `POST /jobs/:id/reconcile` để lấy kết quả đã có trên Flow thay vì tạo lại. Toàn bộ: build, lint, typecheck sạch; 479 test đạt |
| 09:25 | Đối soát lô Mai+Bim (`POST /batches/d321c306…/reconcile`) | **Lỗi.** Tab đang ở trang chi tiết nên extension đọc nhầm link `/edit/…` của dải ảnh làm kết quả ("Detail page of 8b444756… did not open"). Sửa: trang có ô ảnh mang `data-media-id` thì chỉ đọc kết quả từ các ô đó |
| 09:25 | Hàng đợi tự dừng `captcha` | **Báo nhầm**, đúng rủi ro trong checklist: chân trang Flow luôn có câu "This site is protected by reCAPTCHA and the Google Privacy Policy and Terms of Service apply". Không có cảnh báo thật. Sửa: bỏ đúng câu này trước khi dò; mọi chữ "captcha" khác vẫn dừng hàng đợi. Mẫu không nêu tên dịch vụ vì bộ quét ràng buộc cấm extension nhắc tới nó (giữ nguyên luật quét). Hàng đợi chỉ chạy lại khi người dùng đồng ý |
| 09:35 | Tự nạp lại extension | Người dùng không muốn nạp lại bằng tay mỗi lần sửa. Thêm: mỗi bản build có mã (`dist/build-id.txt`, nhúng vào extension); server so với mã extension báo khi kết nối, giữa hai đơn vị việc thì gửi `extension.reload` (tối đa 1 lần/phút); extension gọi `chrome.runtime.reload()` rồi tải lại tab Flow. Cần nạp tay **lần cuối** để có tính năng này. Toàn bộ: build, lint, typecheck sạch; 481 test đạt |
| 09:31 | Người dùng nạp lại extension lần cuối (bản `a2be095d5c3d`), xác nhận Flow không có cảnh báo và cho hàng đợi chạy tiếp | Mở lại lô Mai+Bim để đối soát; lô hải đăng vẫn chờ đối soát |
| 09:33 | Kết quả đối soát | **Đối chiếu bằng chữ chạy được:** khớp ảnh hải đăng với P1; nhận ra ảnh Mai và Bim theo prompt. **Flow Agent tạo sai khổ:** Mai và Bim ra 1376x768 (ngang) dù tin nhắn ghi "Aspect ratio: 9:16"; server đánh `VERIFICATION_FAILED` và tự xếp lại cho driver `click`, đúng thiết kế. **Tải file lỗi:** thẻ ảnh trên lưới không có nút "More options" (`Cannot read properties of undefined`). Hai job `click` của Mai và Bim đã gửi lên Flow (09:35, 09:36) rồi lỗi ở bước tải, nên Flow có thêm 2 ảnh (miễn phí) |
| 09:38 | Sửa tải file | Thẻ không có menu thì mở trang chi tiết và bấm "Download media" (thấy trên trang chi tiết), chọn kích thước nếu Flow hỏi. 149 test extension đạt. **Extension tự nạp lại** bản `1343f7b44e3d` lúc 09:38:50, không cần người dùng |
| 09:39 | Đối soát lại | Lô hải đăng `756ee8af` và job `click` của Mai (`9db24fc8`), Bim (`b941ccf4`): đối soát, không gửi thêm |
| 09:43 | Kết quả đối soát | **Hải đăng xong trọn quy trình** (agent): đối chiếu, tải về, gắn vào thực thể, 1376x768. File Flow đặt tên `<tiêu đề>_<8 ký tự đầu mã media>.png` (trả lời câu hỏi checklist: tên file tải về có mã media). Mai và Bim (`click`) đối soát đúng ảnh nhưng "Chrome started no download from Flow" |
| 09:47 | Sửa: chờ 500 ms trước khi bấm Download media | Mai tải được: `ref-a91e6e50-f38abccf.png`, 768x1376 (driver `click` đặt đúng 9:16). Bim vẫn lỗi tải (lặp lại 3 lần) |
| 09:50 | Sửa: chờ nút sẵn sàng; nếu Flow bỏ qua lần bấm đầu thì bấm lại một lần | **Bim tải được**: `ref-ed89f1de-149278bf.png`. Cả 3 ảnh tham chiếu xong. Extension tự nạp lại 3 lần (09:38, 09:46, 09:50), không cần người dùng |
| 09:51 | Ảnh 2 scene (dọc, `agent`, Nano Banana 2.1, có tham chiếu Mai, Bim, hải đăng) | Đã xếp hàng |
| 09:53 | Kết quả ảnh scene (`agent`) | Flow Agent lại tạo **khổ ngang** (1376x768) dù tin nhắn ghi "Aspect ratio: 9:16" và có ảnh tham chiếu ("Mai wraps shivering fox", "Mai turns on lighthouse lamp"). Kết luận: Flow Agent không làm theo khổ trong tin nhắn; cần tìm cách đặt khổ (có thể qua "Agent settings") trước khi dùng `agent` cho ảnh dọc. Server tự xếp lại cho `click` |
| 09:54 | Ảnh scene bằng `click` | "Asset picker did not open". Hộp chọn mới không có tiêu đề: danh sách `listbox` "Asset list", ô "Search assets", thẻ tab (All, Images, Videos, Voices, Characters, Avatars, Uploads), lựa chọn tên "<tiêu đề> Image". Sửa: nhận hộp qua danh sách, khớp tiêu đề kèm hậu tố loại, tìm qua ô search nếu chưa thấy. Lỗi chưa gửi gì lên Flow nên chạy lại an toàn |
| 09:58 | Ảnh 2 scene bằng `click` | **Đạt.** Hai ảnh dọc 768x1376 (`image-48c4ec0d-db95910f.png`, `image-2fb2d93d-c56b3835.png`), đã gắn 3 ảnh tham chiếu qua hộp chọn mới, đặt khổ 9:16 qua bảng settings. Xem ảnh: Mai (tóc bob, áo mưa vàng, ủng đỏ), Bim (cáo đỏ đuôi trắng) và hải đăng sọc đỏ trắng nhất quán giữa ảnh tham chiếu và 2 scene. Không có cảnh báo Flow |

## Phase 05: video (tốn credit)

| Giờ | Bước | Kết quả |
|---|---|---|
| 09:58 | Video thử scene 1 (Omni 1.2 Flash, 6 giây, khung đầu) | `PREPARE_FAILED`, chưa tốn credit: nút settings giờ tóm tắt "Video · 720p · 9s crop_9_16 x1", không ghi tên model. Sửa: xác nhận model trên nút chọn model; trước khi bấm tạo, bảng tóm tắt phải ghi đúng độ dài |
| 10:00 | Lần 2 | Chặn đúng trước khi tốn credit: Flow vẫn 9s dù ô Length = 6 |
| 10:02 | Lần 3 | Job chạy khi tab Flow còn đang tải lại sau lần extension tự nạp lại (extension kết nối lại 0,1 giây sau). Sửa: driver chờ (chỉ nhìn) tối đa 20 giây cho ô prompt hiện ra |
| 10:07 | Lần 4 | Mô tả ô Length: `input type=range min=0 max=12 step=1`, giá trị là vị trí thanh trượt chứ không phải giây (vị trí 6 = 9s với Omni 3-15 giây). Sửa: đặt vị trí rồi đọc số giây trên bảng tóm tắt để chỉnh lại; chọn model trước độ dài |
| 10:08 | Lần 5: **video gửi lên Flow** (10:08:25, ước 24 credit) | Model và độ dài đúng trước khi bấm. Flow tạo video, nhưng job `TIMEOUT` sau 600 giây: ô video trên lưới (`flow-video-tile`, ảnh "Generated video thumbnail") **không có `data-media-id`**, nên extension không thấy kết quả mới. Sửa: ô không có mã được nhận bằng khóa từ nguồn ảnh; khi mở thì dùng mã edit trên URL trang chi tiết (mã Flow thật). Đối soát job, không gửi lại |
| 10:23 | Đối soát video | Lỗi "Result … is not on the page" (3 lần, không tốn credit): đối soát **đã tìm đúng video** theo prompt, nhưng quay về lưới trước khi tải, và từ lưới không mở lại được video theo mã edit. Thêm 2 sửa: khóa ô không mã theo tiêu đề (Flow ký lại URL ảnh mỗi lần hiện lưới), bỏ qua ứng viên đã rời trang. Sửa chính: tải ngay trên trang chi tiết khi trang có nút Download, và nhớ ô của từng mã edit |
| 10:28 | **Video scene 1 đạt** | `video-48c4ec0d-d4168550.mp4`: h264 720x1280, 6,04 giây (trong dung sai ±0,25), có tiếng aac; gắn vào scene (`vertical_video_status: COMPLETED`). Khung giây 3: Mai ôm Bim trước hải đăng, đúng prompt. Đã tốn 1 video Omni (ước 24 credit) |
| 10:28 | Video scene 2 | Gửi 10:28:45, Flow tạo xong nhưng job `TIMEOUT`: ô video hiện ngay khi bắt đầu tạo, extension mở lúc chưa xong, không khớp, rồi không xét lại. Sửa: ô mới chưa khớp được mở lại sau mỗi 60 giây. Đối soát: **đạt**, `video-2fb2d93d-f164535b.mp4` 720x1280, 6,04 giây; khung giây 3 đúng nội dung (Mai bật đèn, Bim ngồi bên chân). Tổng đã tốn 2 video Omni |

## Phase 06: hậu kỳ

| Giờ | Bước | Kết quả |
|---|---|---|
| 10:40 | Dựng phim (không thuyết minh, chữ trên hình, phụ đề `cinematic_gold`) | Phim 10,1 giây 720x1280. **Lỗi:** phụ đề tràn ngang khung dọc 720 px. Sửa: cỡ chữ tự thu để dòng dài nhất vừa 90% bề ngang (commit `1139dd2`) |
| 10:42 | Dựng lại có nhạc nền (file có sẵn, âm lượng 0,3, fade in/out) | **Đạt.** Phụ đề vừa khung, chữ trên hình đúng scene ("Stormy night", "The lamp wakes"), có tiếng (mean -26,8 dB). Nhạc thử là file sine tự tạo vì máy không có file nhạc |
| 10:43 | TTS OmniVoice | **Bỏ qua:** máy không có Python 3.10 (`omnivoice`, `torch`); chưa cài vì ngoài phạm vi |
| 10:44 | Review bằng AI (`claude` CLI, light) | **Đạt**, 38 giây: tổng 7,32 "acceptable"; scene 1 7,78, scene 2 6,85 với 2 lỗi HIGH đúng thực tế (đèn đã sáng từ giây 0; máy quay xoay làm khung nhảy) |

## Phase 07: xuất bản

| Giờ | Bước | Kết quả |
|---|---|---|
| 10:42 | SEO (`claude` CLI) | **Đạt**, 18 giây: 3 tiêu đề, 21 tag = 484/500 ký tự (tính cả dấu nháy), 15 hashtag, mô tả 3 phần; lưu `youtube_seo.json` |
| 10:43 | Ảnh thumbnail trên Flow (`click`, khổ ngang, tham chiếu Mai và Bim) | **Đạt** lần đầu, 35 giây |
| 10:45 | Ghép thumbnail và logo (kênh thử `lighthousefox`, icon cắt từ ảnh Mai) | **Đạt:** thumbnail 1280x720 có 2 dòng chữ và logo; video có logo góc dưới phải, không che phụ đề. Upload YouTube đã bỏ khỏi phạm vi |

## Phase 03b: lô 10 ảnh bằng Flow Agent

| Giờ | Bước | Kết quả |
|---|---|---|
| 10:44 | Lô 10 ảnh ngang (`agent`, video "Ep 2", 10 scene) | Gửi một lần lúc 10:44:37. Lỗi 1: extension đếm cả 10 ô đang chờ tạo nên coi như xong ngay và không mở được ô chờ. Sửa: lô `agent` chỉ đếm và mở ô đã có `data-media-id`. Đối soát lô (10:46): **đối chiếu khớp đủ, tải ảnh đầu được**, 9 ảnh sau "Chrome started no download" |
| 11:02 | Nguyên nhân lỗi tải | Chrome chặn "tải nhiều file tự động": mỗi trang chỉ được tải một file mà không cần cú bấm thật (giải thích luôn lỗi tải chập chờn của Bim). Đúng tình huống checklist đã lường: chuyển nút Download sang cú bấm thật qua debugger (`Input.dispatchMouseEvent`, như Generate), kiểm nút không bị che, không vô hiệu, không có cảnh báo |
| 11:09 | Đối soát lô với cú bấm thật cho Download | **Đạt: 10/10** (đối chiếu khớp 10, không thiếu, không thừa, không sai khổ; tải đủ 10 file). Một tin nhắn, một lần Enter. Không có cảnh báo Flow |

## Phase 04: sửa ảnh và upload

| Giờ | Bước | Kết quả |
|---|---|---|
| 11:11 | Sửa ảnh CONTINUATION (scene 3 nối scene 2, `click`) | Lỗi 1 (chưa gửi): ô prompt trang `/edit/` tên "What do you want to change?". Sửa nhãn. Lần 2: Flow tạo xong nhưng extension từ chối vì trang chi tiết của ảnh sửa hiện **ảnh gốc** lớn nhất. Sửa: chấp nhận khi trang có hiện mã của ô ở bất kỳ ảnh nào. Đối soát: **đạt**, `image-7797bad4-6a665743.png` 768x1376, đúng nội dung (cùng phòng đèn, Mai vẫy thuyền, Bim nhảy) |
| 11:14 | Upload ảnh từ máy (thumbnail vào scene mới của Ep 2) | Lần 1: "Upload input not found" (menu Add media không có ô chọn file). Sửa: thả file vào trang bằng kéo-thả (`DataTransfer`). Lần 2: **đạt**, Flow nhận file, gắn vào scene |
| 11:16 | Video Omni **tham chiếu** (scene 3, ảnh tham chiếu Mai và Bim) | **Đạt trọn quy trình ngay lần đầu**, khoảng 1 phút, không cần đối soát: 720x1280, 6,04 giây, đúng nội dung và nhất quán nhân vật |
| 11:18 | Video Omni **khung đầu + khung cuối** nối scene 1 sang scene 2 (`chain`, `transition_prompt`) | Gắn ô Start và End, gửi và tải về đều chạy ngay lần đầu (720x1280, 6,04 giây). **Nhưng khung cuối sai ảnh:** ảnh sửa của scene 3 giữ nguyên tiêu đề Flow của ảnh scene 2 ("Mai turns lamp on"), hộp chọn chỉ hiện ảnh mới nhất nên gắn nhầm. Đã tốn credit cho video này. Sửa server: khung hoặc ingredient có tiêu đề trùng với ảnh khác trong project thì scene bị bỏ qua trước khi xếp hàng, kèm cách đổi tên (`sw-doctor` có hướng dẫn). Chạy lại đúng cần đổi tên ảnh trên Flow |
| 11:23 | Video Omni **text** (Ep 2, khổ ngang, 5 giây) | **Đạt trọn quy trình ngay lần đầu**: 1280x720, 5,03 giây |

## Tổng kết (11:25)

Đã chạy thật trên Flow từ tạo project, nhân vật tới phim hoàn chỉnh, SEO và thumbnail. Suốt buổi **không có cảnh báo thật nào từ Flow** (một lần dừng vì nhận nhầm dòng chữ reCAPTCHA ở chân trang, đã sửa). Đã tốn credit cho 5 video Omni 1.2 Flash (ước tối đa 24 mỗi video); ảnh miễn phí.

Giao diện Flow ngày 04/12 khác nhiều so với bản thử 03/12. Đã sửa trong buổi (mỗi sửa có test, đã commit; extension tự nạp lại từ lần thứ 3):

- Kết nối: service worker MV3 ngủ thì không kết nối lại; extension tự nạp lại khi có bản build mới.
- Ô prompt: "Describe your goal" và "What’s next?" (Flow Agent), "What do you want to change?" (trang sửa).
- Lưới kết quả: ô `flow-grid-tile-container` với `data-media-id` (ảnh), ô video không có mã (khóa theo tiêu đề, dùng mã edit khi mở); mã trên URL trang chi tiết khác mã của ô; ô hiện ngay khi bắt đầu tạo.
- Tải file: không còn menu trên ô, tải từ trang chi tiết; Chrome chặn tải tự động từ file thứ hai nên nút Download dùng cú bấm thật qua debugger.
- Hộp chọn tài sản: danh sách "Asset list" và ô "Search assets", mục tên "<tiêu đề> Image".
- Bảng settings: không ghi tên model; độ dài là thanh trượt theo vị trí; kiểm độ dài trước khi bấm tạo.
- Upload: không có ô chọn file, thả file vào trang.
- Server: đối soát lại job hoặc lô đã gửi (`POST /jobs/:id/reconcile`, `POST /batches/:id/reconcile`); chặn khung video có tiêu đề Flow trùng; phụ đề vừa khung dọc.

Câu hỏi checklist đã có câu trả lời:

- Tên file Flow tải về có mã media: `<tiêu đề>_<8 ký tự đầu mã>.png`.
- Flow Agent **không làm theo khổ ghi trong tin nhắn** (luôn ra 16:9); lô ảnh dọc sẽ bị xếp lại cho `click`.
- Bấm bằng script không đủ cho nút Download (Chrome chặn tải tự động); đã chuyển sang cú bấm qua debugger.
- Độ lệch độ dài video thực tế: 6,04 giây cho 6 giây và 5,03 cho 5 (trong dung sai ±0,25).

Chưa làm:

- TTS (máy không có Python 3.10), Veo 3.1 Lite (chỉ thử Omni), video qua Flow Agent.
- Tắt extension giữa job, bỏ một prompt khỏi lô, phản ứng của Flow Agent với `UNSAFE_GENERATION`.
- Chạy `sw-pipeline` bằng skill từ đầu tới cuối; mở dashboard trên trình duyệt thật (server trả `/dashboard/` 200).
- Video khung đầu + khung cuối đúng ảnh: cần đổi tên một trong hai ảnh "Mai turns lamp on" trên Flow rồi chạy lại.
- "Clear prompt" có gỡ ingredient không: chưa quan sát.
