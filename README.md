# Mảnh – upload/download file nhanh bằng cách chia nhỏ

Web tĩnh (HTML + JS) chạy trên **GitHub Pages**, lưu file trên **Firebase Realtime Database** của bạn.

## Cài đặt (3 bước, khoảng 5 phút)

**1. Mở Rules cho Firebase.** Hiện Rules của bạn là `read: false / write: false` nên web chưa đọc/ghi được.
Vào Firebase Console → Realtime Database → tab **Rules** → xóa nội dung cũ → dán toàn bộ file
`firebase-rules.json` → **Publish**. (Trang web cũng có sẵn nút "Sao chép Rules" khi gặp lỗi này.)

**2. Đưa lên GitHub.** Tạo repo mới, tải toàn bộ file trong thư mục này lên nhánh `main`.

**3. Bật Pages.** Repo → Settings → Pages → Source: *Deploy from a branch* → `main` / `(root)` → Save.
Vài phút sau web chạy tại `https://<tên-bạn>.github.io/<tên-repo>/`.

Thử ngay: chọn một file, đợi xong, bấm **Chia sẻ** → **Sao chép link**, rồi mở link đó trong tab mới để xem trang tải xuống.

## Các file

| File | Việc của nó |
|---|---|
| `index.html`, `app.js`, `style.css` | Trang chính: upload, kho file, chia sẻ, xóa |
| `d.html`, `download.js` | Trang tải xuống mà người nhận link mở (chỉ có nút Tải xuống) |
| `core.js` | Engine chia mảnh, upload/download song song, thử lại, xóa |
| `ui.js` | Phần giao diện dùng chung (nút tải, thông báo, ghi file) |
| `config.js` | Địa chỉ Firebase, kích thước mảnh, số luồng |
| `firebase-rules.json`, `firebase-rules.auth.json` | Rules dán vào Firebase |

Link cũ dạng `index.html#<id>` vẫn dùng được: trang chính tự chuyển sang `d.html`.

## Kiến trúc

| Yêu cầu | Cách làm ở đây |
|---|---|
| Database chỉ lưu thông tin quản lý | `files/{id}` = tên, dung lượng, loại, số mảnh, trạng thái, thời gian. Có `.indexOn: createdAt` |
| File vật lý | `chunks/{id}/{i}` = từng mảnh 256 KB dạng base64 (RTDB không có Object Storage) |
| Upload song song | 8 mảnh gửi cùng lúc, qua HTTP/2 tới Firebase Singapore |
| Tự thử lại | Lỗi mạng/5xx/429: thử lại tối đa 6 lần, chờ tăng dần; mất mạng thì đợi có lại mạng |
| Tiếp tục khi đứt | `id` sinh từ nội dung file; tải lại trang rồi chọn lại cùng file thì chỉ gửi các mảnh còn thiếu |
| Chống trùng | Cùng file đã có trong kho thì xong ngay, không gửi lại |
| Download nhiều luồng | 8 mảnh kéo song song, ghép đúng thứ tự; Chrome/Edge ghi thẳng ra đĩa (không giữ cả file trong RAM) |
| Hủy / thử lại | Mỗi file upload/download có nút Hủy; lỗi có nút Thử lại |
| Chia sẻ | Nút **Chia sẻ** mở hộp thoại: sao chép link, chia sẻ qua ứng dụng (điện thoại, gồm Zalo), Facebook, Telegram, Email. Link trỏ tới trang riêng `d.html`, người nhận chỉ thấy tên file, dung lượng và một nút **Tải xuống** |
| Xóa file | Nút **Xóa** (biểu tượng thùng rác) hiện với file bạn đã tải lên từ trình duyệt này. Xóa sạch mảnh, thông tin và mã xóa trên Firebase |
| Dung lượng file | Không giới hạn trong code. File rất lớn: bản đồ mảnh tự gom nhiều mảnh vào một ô |

Tương đương "bảng SQL": `files(id PK, name, size, type, chunks, chunk_size, status, created_at)` + index `created_at`;
`chunks(file_id, idx, data)`; `keys(file_id, delete_key)` không ai đọc được.

## Xóa file hoạt động thế nào

Không cần đăng nhập. Lúc upload, trình duyệt tạo một **mã xóa** ngẫu nhiên, lưu lên `keys/{id}` (Rules cấm đọc) và giữ một bản trong trình duyệt của bạn.
Khi bấm Xóa, trình duyệt gửi mã đó vào `deletes/{id}`; chỉ khi mã khớp, Rules mới cho xóa các mảnh, thông tin file và mã.

- Chỉ **đúng trình duyệt đã upload** mới thấy nút Xóa. Xóa dữ liệu duyệt web, dùng máy khác hoặc cửa sổ ẩn danh thì mất quyền xóa file cũ.
- Khi đó bạn vẫn xóa được trong Firebase Console (Realtime Database → Data → xóa `files/{id}`, `chunks/{id}`, `keys/{id}`).
- Khi xóa, link đã chia sẻ cho người khác cũng hết dùng được (trang tải xuống báo "Không tìm thấy file").

## Giới hạn thật (đọc kỹ)

Bạn chỉ dùng GitHub nên **không có backend**, vì vậy mấy thứ sau **không làm được** và đã được thay thế:

- **Presigned URL, Cloudflare R2/S3, CDN edge, Range request, Brotli**: cần storage riêng và/hoặc server.
  Thay bằng: trình duyệt ghi thẳng vào Firebase, tự chia mảnh và kéo nhiều luồng (cùng ý tưởng IDM). Dữ liệu dạng JSON do Firebase tự nén gzip.
- **Dung lượng**: code không giới hạn kích thước file, nhưng gói miễn phí Spark của Firebase có 1 GB lưu trữ và 10 GB tải xuống/tháng, tính cho **tất cả** file cộng lại.
  Base64 phình thêm khoảng 33%, nên 1 GB chứa được khoảng 750 MB file. Hết dung lượng thì Firebase từ chối ghi tiếp (upload báo lỗi). Muốn nhiều hơn thì nâng lên gói Blaze (trả theo mức dùng).
- **File rất lớn**: Chrome/Edge ghi thẳng ra đĩa nên tải bao nhiêu cũng được. Trình duyệt khác (Safari, Firefox) phải giữ cả file trong RAM, nên với file trên 500 MB trang sẽ hỏi lại trước khi tải.
- **Riêng tư**: ai có link (hoặc đọc được database) đều tải được file. Đừng đưa file riêng tư lên.
- **Chống lạm dụng**: vì không giới hạn kích thước, với `firebase-rules.json` ai biết địa chỉ database đều upload được và có thể làm đầy dung lượng.
  Nên dùng chế độ ẩn danh bên dưới để chỉ cho trình duyệt đã đăng nhập ẩn danh ghi dữ liệu.

Nếu sau này cần tốc độ/dung lượng lớn: chuyển sang Cloudflare R2 + một Worker nhỏ cấp presigned URL. Phần giao diện và logic chia mảnh giữ nguyên, chỉ thay các hàm `_req` trong `core.js`.

## Chế độ ẩn danh (khuyên dùng): chặn người lạ ghi vào database

1. Firebase Console → Authentication → Sign-in method → bật **Anonymous**.
2. Project settings → General → copy **Web API Key**, dán vào `apiKey` trong `config.js`.
3. Dán `firebase-rules.auth.json` vào Rules → Publish.

Khi đó mỗi trình duyệt tự đăng nhập ẩn danh và chỉ những phiên đã đăng nhập mới ghi được. Đọc và tải file vẫn công khai theo link. Cách xóa file vẫn như trên.

## Tùy chỉnh

`config.js`: `chunkSize` (64–256 KB) và `concurrency`. Nếu đổi `chunkSize` ra ngoài khoảng 64–256 KB thì sửa tương ứng trong Rules (`chunkSize` và độ dài chuỗi mảnh `360000`).

## Kiểm thử

`npm test` chạy 10 bài kiểm tra engine với server Firebase giả: gửi/nhận đúng từng byte, chống trùng, tiếp tục sau khi hủy, tự thử lại khi 503, Rules chặn, file rỗng, file lớn không bị chặn, mảnh bị mất, xóa bằng mã xóa (người khác và mã sai bị từ chối), upload tiếp từ trình duyệt khác, đăng nhập ẩn danh.
