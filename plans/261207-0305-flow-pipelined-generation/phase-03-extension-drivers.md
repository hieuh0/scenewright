---
phase: 3
title: "Driver gửi-trả tab và lượt thu"
status: completed
priority: P1
effort: "1.5d"
dependencies: [1]
---

# Phase 3: Driver gửi-trả tab và lượt thu

## Goal
Extension làm được 2 việc mới:
- Dừng job click ngay sau khi Flow nhận lệnh gửi, khi spec có `handoff`.
- Chạy một lượt thu: quét lưới một lần, khớp các ô mới với nhiều job đang chờ, rồi tải về.

Vẫn một tab, và mỗi lúc chỉ một đơn vị chạy (`RunQueue` và `WorkTracker` giữ nguyên nguyên tắc này).

## Files to Create / Modify
- Sửa `apps/extension/src/content/click-driver.ts`:
  - Có `handoff` thì `return` sau khi gửi `job.submitted` với `accepted: true`.
  - Tách phần mở ô, đọc chi tiết và tải về trong `watchForResult` và `deliver` thành hàm dùng chung.
- Tạo `apps/extension/src/content/collect-driver.ts`, chứa `collectJobs(page, host, spec)`.
- Sửa `apps/extension/src/content/main.ts` (định tuyến `jobs.collect`) và `apps/extension/src/content/driver-host.ts` nếu cần `collect_id`.
- Sửa `apps/extension/src/background/work-tracker.ts`:
  - Đơn vị gửi-trả tab kết thúc khi có `job.submitted`.
  - Lượt thu kết thúc khi có `collect.done`.
  - Thêm id cho lượt thu: `collect_id`.
- Sửa `apps/extension/src/background/main.ts` để heartbeat, abort và work.lost mang `collect_id`.
- Sửa `apps/extension/src/flow/flow-page.ts`: thêm `pendingResultIds()`, trả các ô còn hiện phần trăm hoặc chưa có ảnh. Theo thử thật, ô đang render hiện "NN%".
- Sửa `apps/extension/test/fake-flow.ts`: cho nhiều lượt render chạy cùng lúc, mỗi lượt xong sau một thời gian riêng, và cho một ô bị lỗi.
- Test: `click-driver.test.ts`, test mới `collect-driver.test.ts`, `work-tracker.test.ts`.

## Tasks & Steps
1. **Gửi-trả tab:** chạy chuẩn bị, `submitIntent`, `realClick` và chờ ô prompt trống như cũ. Có `handoff` thì gửi `job.submitted` rồi kết thúc ngay. Không tải gì về.
2. **Lượt thu `collectJobs`:**
   1. Gọi `ensureProjectGrid(flow_project_url)` rồi `setAgentPanel(false)`.
   2. **Ô cần mở:** là ô mới với ít nhất một job (không nằm trong `known_media_ids` của job đó), không thuộc `skip_ids`, và không còn đang render.
   3. Với mỗi ô, theo thứ tự trên lưới: `openDetail`, rồi `readDetail` với danh sách prompt của mọi job còn chờ, mỗi job gồm cả dạng prompt có mention (`promptAsShown`).
      - Khớp với job X thì tải về như `deliver` hiện nay, gửi `job.downloaded` cho X, rồi bỏ X khỏi danh sách.
      - Không khớp thì thêm ô vào `unmatched_ids`.
   4. **Ô lỗi:** chỉ gửi `job.failed FLOW_REJECTED` cho job X khi chữ lỗi nằm **trong ô đó** và chi tiết của ô khớp prompt của X. Không dùng `failureTexts()` của cả trang để gán lỗi.
   5. Sau mỗi ô gửi `job.status` cho các job còn chờ, lấy phần trăm của từng ô nếu đọc được, để coordinator biết lượt thu vẫn đang chạy.
   6. Dừng khi hết ô hoặc hết `budget_s`. Gửi `collect.done` kèm `unmatched_ids`.
   7. Bị abort hoặc gặp cảnh báo thì dừng theo `run.guard()` như các driver khác.
3. Không thêm vòng chờ nào trong lượt thu: mỗi lượt chỉ quét một lần. Việc lặp lại do server quyết định.
4. **Test với fake-flow:**
   - Spec có `handoff`: chỉ có `submit_intent` và `submitted`, không mở ô nào, và đơn vị kết thúc.
   - Có 3 job đang chờ và kết quả xong theo thứ tự 3-1-2: mỗi job nhận đúng file của nó.
   - Ô đang render không bị mở. Ô lạ (prompt không thuộc job nào) nằm trong `unmatched_ids`, và lượt sau không mở lại khi có trong `skip_ids`.
   - Ô lỗi được gán đúng job theo prompt. Chữ lỗi ở ô không xác định được thì không gán cho job nào.
   - Hết `budget_s` thì vẫn gửi `collect.done`.
   - Abort giữa lượt thu: không còn tải về nào chạy tiếp, vì `DownloadWatcher` dùng chung như đã sửa ngày 04/12.
   - `work-tracker`: lượt thu được giao, chạy và kết thúc giống lô Flow Agent. Một `collect.done` đến trễ của lượt cũ không kết thúc lượt mới.

## Verification
- `pnpm --filter extension test`, `pnpm --filter extension build`, `pnpm -r typecheck` và `pnpm -r lint`.
- `constraints.test.ts` vẫn đạt: không có MAIN world, không gọi `batchexecute`, và chỉ bấm qua `chrome.debugger`.
