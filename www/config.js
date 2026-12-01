// Bản APK: mặc định chạy ngoại tuyến; bấm nút mây để chuyển sang trực tuyến (Goong).
// Khóa Goong có thể dán vào GOONG_API_KEY bên dưới, hoặc (khuyên dùng) để GitHub Secret GOONG_API_KEY tự chèn lúc build.
// Lưu ý: khóa nằm trong APK thì ai giải nén APK cũng đọc được.
window.USER_CONFIG = {
  OFFLINE_MODE: 'only',
  QUIET: true,                                  // true: ẩn các chú thích kỹ thuật; đặt false để hiện lại
  OFFLINE_GRAPH_URLS: ['data/roads.bin?v=1'],   // chỉ có bản thô trong APK
  GOONG_API_KEY: 'bUYTn6DOXdh2j1YZdqNi8AfkMB5MXN43PuHe4TpC'                             // dán khóa REST API của Goong vào đây (nếu không dùng GitHub Secret)
};
