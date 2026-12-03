# Phase 09: Chuyển dữ liệu từ Flow Kit

## Mục tiêu
Mang project cũ trong `flowkit/flow_agent.db` sang Scenewright.

## Việc cần làm
1. Sao lưu `flow_agent.db` trước khi đọc.
2. Lệnh `scenewright import-flowkit <đường dẫn db>`: chép project, entity, video, scene, đường dẫn file đã tải.
3. Media chỉ có URL đã ký (có thể đã hết hạn) thì đánh dấu cần tải lại; không gọi RPC của Flow để làm mới.
4. Rà `flowkit/scripts/`: giữ script còn dùng, bỏ script gỡ lỗi một lần.

## Tiêu chí hoàn thành
Import project test `72da1ed2-b6c8-4b31-aae9-fecaf509cf67`: đủ 5 entity, 1 video, 2 scene.
