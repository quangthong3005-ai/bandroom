// Nơi app tải thư viện (library.json + sheet + stems).
// Mặc định: thư mục content/ cùng host với app (GitHub Pages).
// Nếu sau này để stems trên Cloudflare R2 / server khác: đổi thành URL đầy đủ, ví dụ 'https://files.tenband.com/content/'
window.BANDROOM_CONFIG = {
  contentBase: 'content/',
};
