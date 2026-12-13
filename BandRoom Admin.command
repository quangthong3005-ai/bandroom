#!/bin/bash
# Bấm đúp để mở BandRoom Admin (macOS). Cửa sổ Terminal này cần để mở trong lúc dùng Admin / Live.
cd "$(dirname "$0")"
command -v node >/dev/null 2>&1 || { echo "Chưa cài Node.js — tải tại https://nodejs.org"; read -r; exit 1; }
# tự lấy bản app mới nhất (giữ nguyên thư viện đang sửa); không có mạng thì bỏ qua
before=""; after=""
if command -v git >/dev/null 2>&1 && [ -d .git ]; then
  echo "Đang kiểm tra bản mới…"
  before=$(git rev-parse HEAD 2>/dev/null)
  git pull --rebase --autostash --quiet 2>/dev/null || echo "(Không cập nhật được — vẫn mở bản hiện tại)"
  after=$(git rev-parse HEAD 2>/dev/null)
fi
old=$(lsof -ti :5174 -sTCP:LISTEN 2>/dev/null)
if [ -n "$old" ]; then
  if [ "$before" != "$after" ]; then
    echo "Có bản mới — khởi động lại Admin…"; kill $old 2>/dev/null; sleep 1
  else
    echo "Admin đang chạy rồi — mở trình duyệt…"; open "http://localhost:5174"; exit 0
  fi
fi
node admin/server.mjs --open
