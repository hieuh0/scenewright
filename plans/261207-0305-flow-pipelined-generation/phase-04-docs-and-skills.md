---
phase: 4
title: "Tài liệu và skill"
status: completed
priority: P2
effort: "2h"
dependencies: [2, 3]
---

# Phase 4: Tài liệu và skill

## Goal
Sửa các tài liệu và skill đang ghi "mỗi lúc chỉ một job", để chúng khớp với hành vi mới và với ràng buộc 7 đã được người dùng đồng ý sửa.

## Files to Create / Modify
- `plans/261203-2154-scenewright-port/plan.md`: sửa ràng buộc 7 thành "Mỗi lúc chỉ một thao tác bấm (một đơn vị gửi hoặc thu, hoặc một lô Flow Agent); tối đa `max_in_flight` (≤ 4) lượt đang render trên Flow; có khoảng nghỉ giữa các lần gửi; kiểm tra trần credit cho từng job và cho tổng các lượt đang render". Ghi ngày 07/12/2026 và link tới plan này.
- `skills/sw-pipeline.md:139`: bỏ câu "Only one unit of Flow work runs at a time anyway". Thay bằng mô tả: tối đa 4 job video hoặc ảnh click cùng render; job upload, character và edit vẫn chạy riêng.
- `skills/sw-scriptwriter.md:551`, `skills/sw-gen-videos.md` và `skills/sw-gen-images.md`: sửa câu "one at a time".
  - Gợi ý cho người dùng: prompt các scene không được trùng nhau, nếu trùng thì job phải đợi.
- `skills/reference/api.md`: thêm `max_in_flight` trong queue config và `in_flight` trong `GET /queue`.
- Dashboard (`apps/dashboard`): nếu có màn hình đọc `/queue` thì hiện danh sách job đang chờ render, mỗi job kèm phần trăm.

## Tasks & Steps
1. Chạy `grep -rn "one at a time\|one unit" skills apps/dashboard` rồi sửa từng chỗ.
2. Chạy `pnpm --filter server test -- skills` để kiểm tra skill còn hợp lệ.

## Verification
- `grep` không còn câu khẳng định sai nào.
- Test skills và dashboard (nếu có) đều đạt.
