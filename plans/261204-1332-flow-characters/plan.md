---
status: done
created: 2026-12-04
---

# Nhân vật Flow: ngoại hình, tính cách, giọng nói

## Mục tiêu
Mỗi nhân vật của một project Scenewright trở thành một **nhân vật Flow** có ảnh, tên, tính cách và giọng nói. Ảnh scene và video gắn nhân vật đó thay cho ảnh tham chiếu thường, để ngoại hình và giọng nhất quán trong cả series.

Bằng chứng giao diện: [khảo sát 04/12](../reports/261204-1257-survey-flow-characters.md).

## Tiêu chí hoàn thành
1. `PATCH /entities/:id` nhận `personality`, `flow_voice` (một trong 30 giọng Flow) và `voice_style`. Giọng sai tên bị từ chối 400.
2. `POST /projects/:id/flow-characters` xếp một job `character` cho mỗi nhân vật đã có ảnh tham chiếu trên Flow mà chưa có nhân vật Flow. Nó bỏ qua và nêu lý do với nhân vật chưa có ảnh. `GET` trả danh sách nhân vật Flow của project.
3. Job `character` chạy thật trên Flow:
   - Tạo nhân vật từ ảnh tham chiếu, đặt tên, tính cách, giọng và kiểu diễn, rồi bấm Done.
   - Server lưu mã nhân vật Flow.
   - Nếu lỗi xảy ra sau khi đã bấm tạo, job không tạo lại mà báo người kiểm tra.
4. Khi tạo ảnh scene hoặc video, nhân vật đã có nhân vật Flow được gắn từ tab Characters của hộp chọn nguyên liệu. Nhân vật chưa có vẫn dùng ảnh tham chiếu như cũ.
5. Chạy thật trên Flow:
   - Tạo Mai và Bim.
   - Tạo một ảnh scene có gắn cả hai nhân vật.
   - Tạo một video Omni có thoại để kiểm tra giọng, tốn khoảng 12–24 credit.
6. Build, typecheck, lint và toàn bộ test đều đạt. Có test cho từng phần mới.

## Ngoài phạm vi
- Flow Agent vẫn dùng ảnh tham chiếu theo tên như cũ.
- Sửa ảnh nhân vật bằng lời, Create body, Reroll.
- Xoá nhân vật trên Flow. Sau đó người dùng đã chọn "Tôi tự dọn" (13:50) nên đã thêm việc bỏ vào Thùng rác của Flow, khôi phục được: job tạo nhân vật bị lỗi tự bỏ nháp của nó, và có route `discard`.

## Các phase
| # | Việc | Trạng thái |
|---|------|------------|
| 1 | Dữ liệu và API: migration 005 (sao lưu DB trước), schema chung, route, job factory | xong |
| 2 | Driver `character` trong extension, kèm test trên fake-flow | xong |
| 3 | Gắn nhân vật vào job ảnh và video | xong |
| 4 | Chạy thật trên Flow, ghi nhật ký, sửa theo giao diện thật | xong |

## Rủi ro
- Giao diện sau khi bấm Done, danh sách nhân vật khi project đã có nhân vật, và tên của các mục trong tab Characters đều chưa thấy. Driver báo rõ những tên đang hiển thị để sửa nhanh khi chạy thật, giống buổi nghiệm thu.
- Tạo nhân vật dùng model ảnh nên miễn phí. Chỉ video ở phase 4 là tốn credit.

Nhật ký chạy thật: [261204-1400-live-flow-characters-run-log.md](../reports/261204-1400-live-flow-characters-run-log.md).
