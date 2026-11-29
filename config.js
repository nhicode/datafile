// Cấu hình duy nhất bạn cần sửa. Không có bí mật nào ở đây:
// databaseURL và apiKey của Firebase vốn được thiết kế để công khai trên web;
// quyền truy cập do firebase-rules.json quyết định.
export const CONFIG = {
  databaseURL: 'https://datafile-6ea70-default-rtdb.asia-southeast1.firebasedatabase.app',

  // Để trống = chạy ngay, ai cũng upload được (dùng firebase-rules.json).
  // Điền Web API Key = mỗi trình duyệt tự đăng nhập ẩn danh; chỉ trình duyệt đã đăng nhập mới được ghi
  // (dùng firebase-rules.auth.json, xem README).
  apiKey: '',

  chunkSize: 256 * 1024,        // phải khớp với Rules (chunkSize <= 262144)
  concurrency: 12,              // số mảnh gửi/tải cùng lúc
};
