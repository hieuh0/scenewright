---
title: Thử Flow chạy song song và lập plan cuốn chiếu
date: 2026-12-07
summary: Flow nhận 6 ảnh và 4 video render cùng lúc; lập plan cho tối đa 4 lượt đang render
---

# Thử Flow chạy song song và lập plan cuốn chiếu

## What happened
- Hàng đợi chỉ chạy một job từ lúc bấm đến lúc tải xong. Lý do là ràng buộc 7 của plan gốc, và code thể hiện ở `coordinator.ts` (`active`/`dispatch`), `work-tracker.ts` và `run-queue.ts`.
- Thử tay trên project Flow "Title Check":
  - 6 ảnh Nano Banana 2.1 (0 credit) render song song và xong không theo thứ tự gửi.
  - 4 video Veo 3.1 Lite (tổng 40 credit) gửi trong 23 giây, xong cả 4 sau khoảng 100 giây.
  - Không thấy thông báo giới hạn nào.

## Decision
- Người dùng chọn cách B: một tab, các thao tác bấm tuần tự, tối đa 4 lượt đang render. Job xong thì gửi job kế tiếp.
- Ràng buộc 7 sẽ được sửa ở phase 4.

## Next steps
- Plan: `plans/261207-0305-flow-pipelined-generation/`, gồm 5 phase.
- Trước khi làm, commit các thay đổi chưa commit của tính năng tạo project Flow.

> Historical work record — not durable authority. Prefer docs/specs/ADRs for current decisions.
