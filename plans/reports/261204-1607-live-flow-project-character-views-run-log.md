# Chạy thật: tạo project Flow, nhân vật có ảnh chân dung + body + giọng riêng, ảnh có mention (04/12/2026, 15:21–16:20)

Yêu cầu: chạy lại từ đầu, gồm tạo project, tạo nhân vật có giọng, ảnh chân dung, ảnh body, giọng tuỳ chỉnh và một ảnh có mention nhân vật. Người dùng chọn thêm 2 việc vào driver: bấm "Portrait"/"Create body", và để Scenewright tự tạo project Flow thay vì người dùng tạo tay.

Project Scenewright "Paper Kite Test" (`5c30db39`), project Flow "Paper Kite Test" (`f57920ff`, do extension tạo). Suốt buổi Flow không cảnh báo gì. Không tốn credit: chỉ dùng model ảnh.

## Việc đã thêm
- Job mới `flow_project`. `POST /projects/:id/flow-project` (tuỳ chọn `title`) xếp job. Extension bấm "Home", rồi "New project", đặt tên project rồi báo mã về. Server tự liên kết. Job này không bao giờ chạy lại: nếu lỗi sau khi đã bấm, nó báo mã project đã tạo. Migration 006 nới CHECK của `provider_job` (đã sao lưu DB trước: `~/.scenewright/backups/scenewright-261204-1533-before-006.db`, 64 job còn nguyên).
- `POST /projects/:id/flow-characters` nhận `views: ["portrait","body"]`. Server tạo `body_prompt` từ mô tả nhân vật, bỏ phần "Story context".
- Background extension: job bắt đầu từ trang chủ Flow được gửi tới tab của project làm gần nhất. Các tin `character_saved`, `character_discarded` và `flow_project_created` giờ kết thúc job.
- Test server: `FakeExtension` kiểm tra mọi tin nhắn bằng schema của extension, nên tin nhắn mà extension sẽ âm thầm bỏ qua sẽ làm test lỗi.

## Diễn biến

| Giờ | Việc | Kết quả |
|-----|------|---------|
| 15:25 | Khảo sát trang chủ Flow và trang nhân vật Mai (chỉ đọc) | Trang chủ có `add New project`. Trang nhân vật có `Portrait` và `accessibility_new Create body` |
| 15:33 | Tạo project Flow, lần 1 | Kẹt ở CLAIMED, chưa bấm gì. Đã huỷ |
| 15:38 | Lần 2, sau khi sửa cách chọn tab | Vẫn kẹt. Nguyên nhân thật là schema chung đòi `flow_project_url` có dạng `/project/<uuid>`, nên extension âm thầm bỏ job. Sửa: chỉ job `flow_project` được bắt đầu ở `https://flow.google.com/`. Đã huỷ |
| 15:45 | Lần 3 | **Đạt** trong 10 giây. Project `f57920ff` có tên "Paper Kite Test" và được liên kết, tab đang ở project mới |
| 15:46 | 3 ảnh tham chiếu (`click`) | **Đạt** 3/3: Linh, Tofu (dọc) và Windy Hill (ngang) |
| 15:49 | Linh và Tofu với `views` | Lỗi: "Portrait" không vẽ gì. Xem DOM thì đây là 2 ô ảnh: "Portrait" đã chứa sẵn ảnh nhân vật, còn "Create body" là ô trống. Cả 2 nháp tự vào Thùng rác. Sửa: Portrait chỉ kiểm tra, không bấm |
| 15:58 | Chạy lại | Lỗi: "Create body" mở ô "Describe body and outfit…" và cần bấm Start generation. Cả 2 nháp tự vào Thùng rác. Sửa: gõ `body_prompt`, bấm thật vào Start generation, chờ ô Body có ảnh |
| 16:08 | Chạy lại | **Đạt** cả 2. Giọng tuỳ chỉnh "Linh voice" (Autonoe) và "Tofu voice" (Charon). Nhưng ảnh body của Linh là cả một cảnh hoàng hôn, có Tofu và diều, vì mô tả còn kèm "Story context" |
| 16:12 | Bỏ Linh và Tofu vào Thùng rác qua route `discard`, sửa `body_prompt` (nhân vật một mình, nền trơn, không kèm story), tạo lại | **Đạt** cả 2 (`2c276d8b` Linh, `94540ccc` Tofu). Ảnh body: Linh và Tofu đứng một mình, nhìn thấy từ đầu đến chân, nền xám trơn, đúng trang phục |
| 16:17 | Ảnh scene dọc, prompt có `@Linh` và `@Tofu`, gắn Windy Hill làm ảnh tham chiếu | **Đạt** ngay lần đầu (`image-8b2b3f64-d26256ec.png`, 768x1376). Linh thả diều đỏ, Tofu ngồi trong cỏ, cả 2 đúng ngoại hình |

## Sau review (16:20–16:25)
Reviewer độc lập xác nhận 3 điểm đúng: migration 006 an toàn, refine của schema không làm hỏng các loại job khác, và job tạo project không bao giờ bị gửi lại. Reviewer nêu 7 điểm, đã sửa 6:
- Không cho retry job `flow_project` nữa, vì retry bỏ qua bước kiểm tra liên kết và có thể tạo project thứ hai. Nếu project đã được liên kết tay trong lúc job chạy thì giữ nguyên liên kết đó và báo lỗi, nêu cả 2 mã.
- Driver chỉ nhận một project mới khi mã project khác với trang đang mở lúc bấm.
- Không tìm được tab của project gần nhất thì dùng bất kỳ tab Flow nào. Content script không lưu địa chỉ trang chủ như một project.
- Bước body chờ đúng ô Body, không nhầm với ô Portrait đang hiện ảnh. Prompt được gõ thẳng vào ô "Describe body and outfit…".
- Không sửa: khi đặt tên project bị lỗi, mã project chỉ có trong nội dung lỗi.

| Giờ | Việc | Kết quả |
|-----|------|---------|
| 16:23 | Dùng bản đã sửa: bỏ Tofu `94540ccc` vào Thùng rác rồi tạo lại | **Đạt** (`184334e7`, giọng Charon, có Portrait và Body) |

## Kết luận
- Đạt tất cả các phần được yêu cầu: tạo project (cả trên Scenewright và Flow), tạo nhân vật có tính cách, giọng riêng, ảnh chân dung và ảnh body, rồi tạo ảnh có mention.
- Build, typecheck, lint và toàn bộ 523 test đều đạt.
- Thùng rác của project Flow có 7 nháp và nhân vật cũ. Có thể khôi phục. Nhân vật hiện tại: Linh `2c276d8b` và Tofu `184334e7`. Ảnh scene được tạo với Tofu `94540ccc`, nay đã vào Thùng rác.

## Còn mở
- Chưa kiểm tra việc Flow có dùng ảnh body khi tạo scene hay video hay không. Ảnh scene hôm nay đúng nhân vật, nhưng không biết là nhờ ô nào.
- Chưa nghe thử "Linh voice" và "Tofu voice". Muốn kiểm tra giọng phải tạo video Omni (khoảng 24 credit), mà hôm nay tài khoản đang báo hết credit.

## Vẽ nhân vật từ mô tả, không cần ảnh tham chiếu (16:30–16:55)
Người dùng chọn bỏ bước ảnh tham chiếu riêng cho nhân vật.
- Khi nhân vật chưa có ảnh tham chiếu trên Flow, job `character` gõ `image_prompt` của nhân vật (ngoại hình và phong cách project) vào ô "Describe your character…" rồi bấm thật vào Start generation. Nhân vật đã có ảnh tham chiếu vẫn đi theo đường "Add from project".
- `reference-images` bỏ qua nhân vật đã có nhân vật Flow hoặc đang được tạo, với lý do "entity has a Flow character; it needs no reference image". Ghi tên nhân vật trong `entity_ids` thì vẫn tạo được ảnh tham chiếu. Thứ tự mới: nhân vật Flow trước, rồi ảnh tham chiếu cho địa điểm và đồ vật.
- Đặt tên project Flow:
  - Driver chờ project hiện tên mặc định của nó rồi mới gõ. Tên chỉ được coi là đã lưu khi tiêu đề tab đổi thành "Google Flow - <tên>". Nếu chưa lưu, driver thử lại tối đa 3 lần.
  - Driver phát thêm sự kiện `blur` và `keyup`. Lý do: `blur()` không có tác dụng khi cửa sổ không có focus, và Flow lưu tên khi nhận Enter.

| Giờ | Việc | Kết quả |
|-----|------|---------|
| 16:35 | "Paper Kite Test 2": tạo project, nhân vật vẽ từ mô tả có Portrait và Body, ảnh tham chiếu, ảnh scene có mention | **Đạt** tất cả. Ảnh tham chiếu chỉ tạo cho Windy Hill, Linh và Tofu bị bỏ qua đúng. Nhưng tên project Flow vẫn là "Dec 04 - 16:35", vì Flow ghi đè tên đã gõ |
| 16:40 | Thử trong tab riêng có focus | Cùng các bước thì tên được lưu, tiêu đề tab đổi theo, và giữ nguyên sau khi tải lại. Đã sửa tên "Paper Kite Test 2" bằng tay |
| 16:46 | "Paper Kite Test 3" bằng bản chờ tên mặc định | Lỗi sau 3 lần gõ: cửa sổ Flow không có focus nên `blur()` không có tác dụng. Đã liên kết project `3f65687a` bằng PUT và sửa tên bằng tay |
| 16:47–16:52 | "Paper Kite Test 3": nhân vật vẽ từ mô tả, ảnh tham chiếu, ảnh scene có mention | **Đạt** tất cả (Linh `43c451d6`, Tofu `bd18440f`, `image-53e5c25f-eccb478e.png`) |
| 16:53 | "Title Check" bằng bản có thêm `blur`/`keyup` | **Đạt**. Trang chủ Flow hiện đúng tên của cả 5 project |

Project chỉ để thử, có thể xoá: Scenewright "Title Check" (`9d178ab5`) và project Flow "Title Check" (`5452c7f7`), cùng các project "Paper Kite Test" 1 đến 3 nếu không cần nữa. Có 525 test, tất cả đều đạt.
