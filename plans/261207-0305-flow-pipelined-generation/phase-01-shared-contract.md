---
phase: 1
title: "Hợp đồng chung và cấu hình"
status: completed
priority: P1
effort: "3h"
dependencies: []
---

# Phase 1: Hợp đồng chung và cấu hình

## Goal
Thêm vào `packages/shared` cấu hình, tin nhắn và trạng thái cần cho chạy cuốn chiếu. Chưa đổi hành vi: mặc định cũ vẫn chạy như trước cho đến khi phase 2 và 3 dùng tới.

## Trước khi bắt đầu
Working tree đang có thay đổi chưa commit của tính năng tạo project Flow, gồm `flow-project-pipeline.ts`, migration 006 và `project-driver.ts`. Phải commit phần đó trước, để diff của plan này tách riêng.

## Files to Create / Modify
- Sửa `packages/shared/src/flow-job.ts`
- Sửa `apps/server/src/repositories/queue-state-repository.ts` (mặc định `max_in_flight: 4`)
- Sửa hoặc thêm test schema ở chỗ đang test `flow-job.ts`

## Tasks & Steps
1. `QueueConfigSchema`: thêm `max_in_flight: z.number().int().min(1).max(4)`.
   - Ghi chú trong code: giá trị 1 là hành vi cũ, tức một job từ lúc bấm đến lúc tải xong.
   - Cấu hình lưu dạng JSON trong `app_state` và được gộp với mặc định, nên **không cần migration**. Cấu hình cũ không có khoá này sẽ tự nhận mặc định 4.
2. `ClickJobSpecSchema`: thêm `handoff: z.boolean().default(false)`. Khi `true`, driver dừng ngay sau khi Flow nhận lệnh gửi.
3. Tin server → extension `jobs.collect`, gồm:
   - `collect_id`, `flow_project_url`, `ui_language`, `budget_s`
   - `items[]`: `{ job_id, kind, prompt, characters: string[], known_media_ids }`
   - `skip_ids`: các ô đã mở mà không khớp với job nào
4. Tin extension → server `collect.done`: `{ collect_id, unmatched_ids: string[] }`. Kết quả từng job vẫn dùng các tin cũ `job.downloaded`, `job.failed` và `job.status`.
5. Thêm `collect_id` (nullable, tuỳ chọn) vào `heartbeat`, `abort` và `work.lost`, theo đúng mẫu `job_id`/`batch_id` hiện có.
6. `QueueStatus`: thêm `in_flight: { job_id, submitted_at, percent }[]`.
7. Test schema:
   - Spec cũ không có `handoff` vẫn parse được.
   - `max_in_flight` ngoài khoảng 1–4 bị từ chối.
   - `jobs.collect` và `collect.done` parse đúng, và từ chối khi thiếu trường.

## Verification
- `pnpm -r typecheck` và test của package shared đều đạt.
- `pnpm -r test` vẫn đạt toàn bộ, vì chưa có hành vi nào đổi.
