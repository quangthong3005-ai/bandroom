#!/bin/bash
# Bấm đúp để mở BandRoom Admin (macOS). Cửa sổ Terminal này cần để mở trong lúc dùng Admin / Live.
cd "$(dirname "$0")"
if lsof -i :5174 -sTCP:LISTEN >/dev/null 2>&1; then
  echo "Admin đang chạy rồi — mở trình duyệt…"; open "http://localhost:5174"; exit 0
fi
command -v node >/dev/null 2>&1 || { echo "Chưa cài Node.js — tải tại https://nodejs.org"; read -r; exit 1; }
node admin/server.mjs --open
