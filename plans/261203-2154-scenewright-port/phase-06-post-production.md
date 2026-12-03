# Phase 06: Hậu kỳ

## Mục tiêu
Chuyển các phần không dính Flow: ghép video, thuyết minh, nhạc, chữ trên video, review. Làm song song được với phase 02–05.

## Việc cần làm
1. Ghép video và ghép theo độ dài thuyết minh từ `services/post_process.py` (ffmpeg qua tiến trình con).
2. TTS OmniVoice: giữ gọi Python 3.10 qua tiến trình con như `services/tts.py`, gồm mẫu giọng và nhập giọng.
3. Nhạc Suno từ `services/suno.py` và `api/music.py`.
4. Chữ trên video, phụ đề.
5. Review video bằng AI từ `services/video_reviewer.py` và `cli_providers.py` (claude, agy, codex), kèm cấu hình vai trò.

## Tiêu chí hoàn thành
Từ các video có sẵn tạo được bản phim cuối có thuyết minh, nhạc nền và chữ; review trả về điểm và nhận xét.
