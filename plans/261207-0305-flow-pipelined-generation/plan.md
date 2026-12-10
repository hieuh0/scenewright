---
title: "Cuốn chiếu: tối đa 4 lượt render cùng lúc trên Flow"
description: "Một tab và mỗi lúc một thao tác bấm, nhưng cho tối đa 4 job đã gửi cùng chờ Flow render. Job nào xong thì tải về và gửi job kế tiếp."
status: in-progress
priority: P1
effort: "3-4d"
tags: [queue, extension, flow]
created: 2026-12-07
---

# Cuốn chiếu: tối đa 4 lượt render cùng lúc trên Flow

## Overview

Hiện server chỉ giao một đơn vị việc tại một thời điểm và giữ nó từ lúc bấm Tạo đến lúc tải xong (`coordinator.ts:158`, `dispatch()` ở dòng 466). Phần lớn thời gian là chờ Flow render. Plan này tách job click thành 2 bước:
- **Gửi:** chuẩn bị, bấm Tạo, xác nhận Flow đã nhận, rồi trả tab ngay.
- **Thu:** một lượt quét lưới, khớp các ô mới với *mọi* job đang chờ theo prompt, rồi tải những job đã xong.

Server cho tối đa `max_in_flight` job (mặc định 4) đang render. Khi một job xong, server gửi job kế tiếp. Thao tác bấm vẫn tuần tự và vẫn có khoảng nghỉ.

Ràng buộc 7 của [plan gốc](../261203-2154-scenewright-port/plan.md) được người dùng đồng ý sửa ngày 07/12/2026: "mỗi lúc chỉ **một thao tác bấm**, tối đa 4 lượt đang render trên Flow".

## Bằng chứng thử thật (07/12/2026, project Flow "Title Check")

- **Ảnh (Nano Banana 2.1, 0 credit):** gửi liên tiếp 6 prompt cách nhau khoảng 2 giây. Flow nhận cả 6 và render song song, không có thông báo giới hạn. Kết quả **xong không theo thứ tự gửi** (F xong trước E).
- **Video (Veo 3.1 Lite, 10 credit mỗi video, tổng 40 credit):** gửi 4 video trong 23 giây. Cả 4 render cùng lúc và xong sau khoảng 100 giây kể từ lượt gửi đầu, V2 xong cuối. Nếu chạy tuần tự như hiện tại thì ước 6–8 phút.
- **Giao diện:** ô kết quả mới nằm đầu lưới, mới nhất bên trái. Ô ảnh chưa xong chưa có `data-media-id`. Ô video (`flow-video-tile`) không có `data-media-id`, nên dùng khoá từ nguồn ảnh như code hiện tại. Ô prompt trống ngay sau khi bấm Tạo.
- **Còn chưa thấy trên Flow:** giới hạn trên số lượt song song, ô lỗi khi có nhiều lượt cùng chạy, và **Omni 1.2 Flash chạy song song** (mới thử Veo). Phase 5 kiểm tra cả 3 điểm này.

## Phases

| # | Phase | Status |
|---|-------|--------|
| 1 | [Hợp đồng chung và cấu hình](./phase-01-shared-contract.md) | Completed |
| 2 | [Coordinator chạy cuốn chiếu](./phase-02-server-coordinator.md) | Completed |
| 3 | [Driver gửi-trả tab và lượt thu](./phase-03-extension-drivers.md) | Completed |
| 4 | [Tài liệu và skill](./phase-04-docs-and-skills.md) | Completed |
| 5 | [Chạy thật trên Flow](./phase-05-live-run.md) | Pending |

Phụ thuộc: 1 → 2 và 3 (2 và 3 làm song song được vì khác file) → 4 → 5.

## Success Criteria

- [x] Với `max_in_flight = 4`, khi có ≥4 job `image`, `i2v`, `r2v` hoặc `t2v` (driver `click`) cùng một project, Flow có 4 lượt render cùng lúc. Job xong được tải về, rồi job kế tiếp được gửi sau khoảng nghỉ. Test coordinator chứng minh điều này.
- [x] Với `max_in_flight = 1`, hành vi giống hệt bây giờ. Mọi test cũ vẫn đạt.
- [x] Mỗi job vẫn chỉ có đúng một submit intent và không bao giờ được gửi lại. Mất kết nối hoặc khởi động lại server thì các job đang chờ được đối soát, không gửi lại.
- [x] Hai job đang chờ trong cùng một project không bao giờ có cùng prompt (sau `normalizePrompt`), để kết quả luôn khớp được với đúng job.
- [x] Tổng credit ước tính của các job đang chờ không vượt `max_credits_per_batch`.
- [x] Gặp cảnh báo của Flow thì cả hàng đợi dừng, kể cả lượt thu. Khi tiếp tục, các job đang chờ được thu tiếp hoặc đối soát.
- [ ] Chạy thật (phase 5): 4 video Veo 3.1 Lite qua hàng đợi, nhanh hơn tuần tự ít nhất 2 lần, và mỗi file khớp đúng prompt.
- [x] Build, typecheck, lint và toàn bộ test đều đạt.

## Ghi chú triển khai (08/12/2026)

Khác với mô tả trong các phase, có lý do:
- `handoff` là `z.boolean().optional()` (vắng mặt = false) thay vì `.default(false)`, để spec cũ và các test dựng spec tay vẫn đúng kiểu.
- `collect.done` có thêm `matched_ids` (ô đã giao cho job) và `error` (lý do lượt thu dừng sớm). Ô đã giao không bao giờ mở lại; ô không khớp được bỏ qua 60 giây rồi mới xem lại, giống `RECHECK_MS` của driver cũ, phòng khi ô được mở lúc còn đang render.
- Đối soát job hoặc lô độc quyền chỉ chạy khi không còn job nào đang render, vì nó đọc chữ lỗi và đếm kết quả trên cả lưới.
- Huỷ một job đang render (`POST /jobs/:id/cancel`) đặt nó `CANCELLED`; kết quả nếu có vẫn nằm trên Flow.
- Sau review độc lập (08/12):
  - Job bị huỷ hoặc hết hạn vẫn giữ prompt 15 phút; prompt trùng **hoặc chứa nhau** với nó hay với job đang render đều phải đợi, vì extension nhận prompt bằng phép "chứa".
  - Chi phí đã duyệt lưu vào `extra.approved_cost`; job nhận lại sau mất kết nối dùng nó (không có thì tính trường hợp xấu nhất).
  - Khi còn job độc quyền hoặc job project khác cần đối soát, không gửi thêm job mới để các job đang render rút hết.
  - Chỉ đánh `TIMEOUT` sau lượt thu `complete` (không lỗi, còn thời gian); lượt thu không xem được thì đợi thêm 10 phút sau hạn.
  - Tin `job.*` của lượt thu mang `collect_id`; server bỏ qua tin của lượt thu cũ. Lượt thu bị huỷ thì lượt sau cách 15 giây.
  - Chưa làm: lượt thu chưa báo phần trăm từng job (`percent` luôn null); khoá ô video theo `tiêu đề#vị trí` có thể lệch nếu Flow đặt trùng tiêu đề (cần xem ở phase 5).
- Test cũ chạy với `max_in_flight: 1` (mặc định của `createQueueTestEnv`); test cuốn chiếu nằm ở `apps/server/test/queue-pipelined.test.ts` và `apps/extension/test/collect-driver.test.ts`.

## Ngoài phạm vi

- Nhiều tab Flow, hoặc nhiều tài khoản hay IP.
- Chạy cuốn chiếu cho `upload`, `character`, `flow_project`, `edit_image`, `upscale` và lô Flow Agent. Các loại này vẫn chạy riêng một mình như cũ.
- Job đang chờ thuộc 2 project Flow khác nhau cùng lúc. Job của project khác phải đợi các job đang chờ xong hết.

## Rủi ro chính

- **Gán lỗi sai job:** `failureTexts()` đọc chữ lỗi trên cả trang. Cách xử lý: chỉ gán lỗi khi xác định được ô lỗi thuộc prompt nào. Nếu không xác định được thì không gán cho job nào, và job đó sẽ hết hạn rồi được đối soát.
- **Google cảnh báo vì tần suất cao hơn:** vẫn giữ khoảng nghỉ 20–45 giây giữa 2 lần gửi và dừng ngay khi có cảnh báo. Đặt `max_in_flight = 1` là quay về hành vi cũ.
