---
phase: 2
title: "Coordinator chạy cuốn chiếu"
status: completed
priority: P1
effort: "1.5d"
dependencies: [1]
---

# Phase 2: Coordinator chạy cuốn chiếu

## Goal
`QueueCoordinator` vẫn chỉ giao **một đơn vị bấm** tại một thời điểm, nhưng giữ được tối đa `max_in_flight` job đã gửi đang chờ Flow render. Có 2 loại đơn vị bấm: **gửi** và **thu**.

## Files to Create / Modify
- Sửa `apps/server/src/queue/coordinator.ts`
- Sửa `apps/server/src/repositories/queue-job-repository.ts` nếu cần truy vấn job đang chờ theo project
- Sửa `apps/server/src/routes/queue.ts` (trạng thái `in_flight`; huỷ một job đang chờ)
- Sửa `apps/server/test/queue-coordinator.test.ts` và `apps/server/test/queue-helpers.ts`

## Khái niệm
- **Job cuốn chiếu được:** driver `click`, loại `image`, `i2v`, `r2v` hoặc `t2v`. Các loại còn lại (`upload`, `character`, `flow_project`, `edit_image`, `upscale` và lô Flow Agent) là **độc quyền**: chỉ chạy khi không có job nào đang chờ, và chạy như hiện nay.
- **Job đang chờ:** trong DB là `RUNNING`, có `submit_intent_at`, không có `batch_id`, và không phải đơn vị đang chạy. Trong bộ nhớ là `inFlight: Map<jobId, { projectId, prompt (đã normalize), cost, submittedAt, deadlineAt, known: Set }>`.
  - Map được dựng lại từ DB khi extension kết nối, gồm cả job còn dở từ lần chạy trước.
  - Như vậy lượt thu **chính là** đối soát cho các job này. Job độc quyền vẫn đi qua `startReconcileJob` như cũ.
- `ActiveWork` thêm loại `{ kind: 'collect', id: collectId, ... }`.

## Tasks & Steps
1. **Giao job ở chế độ gửi-trả tab.** Trong `startJob`, nếu job cuốn chiếu được và `max_in_flight > 1` thì đặt `handoff: true` trong spec.
   - Khi nhận `job.submitted` với `accepted: true`, chuyển job sang `inFlight` (`deadlineAt = now + job_timeout_s`) và gọi `finishUnit()`.
   - `accepted: false` thì xử lý như hiện nay.
2. **Thứ tự quyết định trong `dispatch()`:** các điều kiện chặn hiện có (tạm dừng, chưa kết nối, đang có đơn vị chạy, cần nạp lại extension) giữ nguyên. Sau đó:
   1. Đối soát job hoặc lô độc quyền còn dở, như cũ.
   2. Nếu có job đang chờ và đã đến lượt thu (`now ≥ nextCollectAt`, hoặc có job quá hạn) thì gọi `startCollect()`.
   3. Lấy job kế tiếp trong hàng. Nếu thoả **đủ cả 6 điều kiện** sau thì gửi:
      - job cuốn chiếu được;
      - `inFlight.size < max_in_flight`;
      - cùng project với các job đang chờ;
      - prompt đã normalize không trùng với job nào đang chờ;
      - tổng credit ước tính cộng job này ≤ `max_credits_per_batch`;
      - `now ≥ nextSubmitAt`.

      Job độc quyền chỉ được gửi khi `inFlight` rỗng.
   4. Ngược lại, hẹn lần `dispatch` kế tiếp vào thời điểm sớm nhất trong `nextSubmitAt`, `nextCollectAt` và hạn của các job.
3. **Hai nhịp thời gian riêng:**
   - `nextSubmitAt`: sau mỗi lượt gửi, nghỉ ngẫu nhiên trong khoảng `min_delay_s` đến `max_delay_s` như hiện nay.
   - `nextCollectAt`: sau mỗi lượt thu, chờ `COLLECT_EVERY_MS = 15 000`.
   - Lượt thu không làm chậm lượt gửi kế tiếp.
4. **`startCollect()`:** gửi `jobs.collect` cho các job đang chờ, kèm `known` và `skip_ids` của từng job, với `budget_s = 120`.
   - Nhận `job.downloaded` hoặc `job.failed` cho job đang chờ: chạy đường thành công hoặc thất bại hiện có (`applyJobSuccess`, kiểm tra video, `applyJobFailure`), rồi xoá job khỏi `inFlight`.
   - `isProgressFor` và `activeJob` cần nhận cả các job này khi lượt thu đang chạy.
   - Nhận `collect.done`: thêm `unmatched_ids` vào `known` của mọi job đang chờ, rồi đặt `active = null` và lập lịch lại. Không áp khoảng nghỉ dài.
5. **Hạn chờ:** trong lượt thu, job đã quá `deadlineAt` bị đánh lỗi `TIMEOUT` với cùng thông điệp hiện nay ("it may still appear in Flow"). Sau khi lượt thu kết thúc, xoá job đó khỏi `inFlight`.
6. **Lease:** watchdog gia hạn lease cho mọi job đang chờ khi còn kết nối. Khi mất kết nối, mọi job đang chờ đi qua `releaseForReconcile` rồi xoá map. Khi kết nối lại, các job đó được dựng lại thành job đang chờ.
7. **Credit:** trong `onSubmitIntent` cho job gửi-trả tab, kiểm tra thêm tổng `cost` của các job đang chờ cộng chi phí thật Flow hiển thị.
   - Nếu vượt thì từ chối. Job được trả về hàng (chưa bấm gì), và `nextSubmitAt` chờ đến sau lượt thu kế tiếp, để không lặp từ chối liên tục.
8. **Cảnh báo:** `pauseForWarning` giữ nguyên (dừng tất cả, huỷ đơn vị đang chạy). Job đang chờ giữ `RUNNING` trong DB. Khi tiếp tục, lượt thu chạy lại.
9. **Các trường hợp còn lại:**
   - `reloadIfStale` chỉ chạy khi `inFlight` rỗng.
   - `dropIfDeleted` xoá các job đang chờ đã bị xoá cùng project.
   - Huỷ một job đang chờ thì xoá nó khỏi map. Kết quả trên Flow nếu có sau đó thì bỏ qua.
   - `status()` trả thêm `in_flight`.
10. **Test** trong `queue-coordinator.test.ts`, dùng kết nối giả:
    - 5 job video cùng project, `max_in_flight = 4`: có đúng 4 lần `job.assign` với `handoff`, mỗi lần cách nhau đúng khoảng nghỉ. Job thứ 5 chỉ được gửi sau khi một job được thu xong.
    - Kết quả về không theo thứ tự gửi: mỗi job nhận đúng file của nó.
    - Job trùng prompt, job khác project và job độc quyền đều phải đợi đúng như quy tắc.
    - Vượt trần credit tổng thì bị từ chối, không lặp từ chối liên tục, và không tạo intent thứ hai.
    - Mất kết nối khi có 3 job đang chờ: không job nào được gửi lại, và sau khi kết nối lại có một lượt thu cho cả 3.
    - Job quá hạn bị đánh `TIMEOUT`. Cảnh báo dừng cả lượt thu.
    - `max_in_flight = 1`: toàn bộ test cũ đạt mà không phải sửa kỳ vọng.

## Verification
- `pnpm --filter server test -- queue-coordinator`, sau đó `pnpm -r test`, `pnpm -r typecheck` và `pnpm -r lint`.

## Risk
- `coordinator.ts` dài 1 201 dòng. Nếu phần job đang chờ làm file khó đọc, tách thành `queue/in-flight.ts` chứa map, hạn chờ và tính credit. Việc gửi tin vẫn do coordinator làm.
