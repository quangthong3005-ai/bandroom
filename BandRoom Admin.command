#!/bin/bash
# Bấm đúp để mở BandRoom Admin (macOS). Cửa sổ Terminal này cần để mở trong lúc dùng Admin / Live.
cd "$(dirname "$0")"
if lsof -i :5174 -sTCP:LISTEN >/dev/null 2>&1; then
  echo "Admin đang chạy rồi — mở trình duyệt…"; open "http://localhost:5174"; exit 0
fi
command -v node >/dev/null 2>&1 || { echo "Chưa cài Node.js — tải tại https://nodejs.org"; read -r; exit 1; }
# tự lấy bản app mới nhất (giữ nguyên thư viện đang sửa); không có mạng thì bỏ qua
if command -v git >/dev/null 2>&1 && [ -d .git ]; then echo "Đang kiểm tra bản mới…"; git pull --rebase --autostash --quiet 2>/dev/null || echo "(Không cập nhật được — vẫn mở bản hiện tại)"; fi
node admin/server.mjs --open
