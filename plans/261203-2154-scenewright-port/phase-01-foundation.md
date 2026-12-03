# Phase 01: Nền móng

## Mục tiêu
Monorepo TypeScript chạy được, có SQLite và API quản lý dữ liệu, chưa dính tới Flow. Mô hình dữ liệu học theo Flow Kit; API thiết kế mới, không giữ đường dẫn cũ.

## Việc cần làm
1. Khởi tạo pnpm workspaces: `apps/server`, `apps/extension`, `apps/dashboard`, `packages/shared`. Node 22 LTS, TypeScript strict, ESLint, Vitest.
2. `packages/shared`: schema zod cho project, entity, video, scene, request, provider job.
3. `apps/server`: Fastify, `better-sqlite3`, migration đánh số. Chuyển schema từ `flowkit/agent/db/schema.py` (bảng `character`, `project`, `material`, `project_character`, `video`, `scene`, `request`, `provider_job`).
4. API CRUD cho project, entity, video, scene, active project, material, model. Tạo entity riêng lẻ cũng phải tự dựng `description` và `image_prompt` (Flow Kit chỉ làm việc này khi tạo kèm project).
5. Chuyển `materials.py` và hàm dựng profile. Sửa hai lỗi đã thấy: dấu chấm đôi khi mô tả kết thúc bằng dấu chấm, và mô tả "da, mắt hoạt hình" bị chèn vào địa điểm, đạo cụ.
6. Endpoint `GET /health`.

## Tiêu chí hoàn thành
- Tạo được project có 3 entity, 1 video, 2 scene bằng API; kết quả giống Flow Kit ngoài hai lỗi đã sửa.
- Test đơn vị cho dựng prompt và cascade xóa.

## Ghi chú
API mới không cần tương thích Flow Kit. Thiết kế theo tài nguyên rõ ràng
(`/projects`, `/projects/:id/entities`, `/videos/:id/scenes`, `/jobs`, `/batches`) và
có sẵn trường `driver` (`agent` hoặc `click`) trên job.
