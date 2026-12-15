#!/bin/bash
# Bấm đúp để mở BandRoom Admin (macOS). Giữ cửa sổ Terminal này mở trong lúc dùng Admin / Live.
cd "$(dirname "$0")"
command -v node >/dev/null 2>&1 || { echo "Chưa cài Node.js — tải tại https://nodejs.org"; read -r; exit 1; }
# Admin tự kiểm tra bản mới trong nền và hiện nút "Bản mới — cập nhật", nên mở ngay, không chờ git
if lsof -ti :5174 -sTCP:LISTEN >/dev/null 2>&1; then
  echo "Admin đang chạy rồi — mở trình duyệt…"; open "http://localhost:5174"; exit 0
fi
exec node admin/server.mjs --open
