# Manga Live Translator (Dịch Truyện Trực Tiếp)

Extension Chrome / Edge (Manifest V3) giúp dịch trực tiếp **Manga (Nhật)**, **Manhwa/Webtoon (Hàn)** và **Comics (Anh)** sang **tiếng Việt** ngay trên ảnh khi đọc trên trình duyệt — tương tự tính năng dịch ảnh của Google Translate / Google Lens.

## Tính năng nổi bật

- **Dịch đè trực tiếp trên bong bóng thoại**: Sử dụng **Gemini Vision API** trả về tọa độ `box_2d` cùng màu nền/màu chữ tương ứng để che chữ gốc tự nhiên.
- **Hỗ trợ ảnh Webtoon/Manhwa dài**: Tự động cắt lát dọc có vùng chồng lấp bằng `OffscreenCanvas`, giữ chữ sắc nét và tự gộp/loại bỏ trùng lặp.
- **Tự co giãn cỡ chữ tiếng Việt**: Binary-search kích thước font vừa khít từng khung thoại, giữ nguyên layout website gốc nhờ Shadow DOM.
- **2 chế độ linh hoạt**:
  - **Tự động dịch khi cuộn ảnh** (`IntersectionObserver`)
  - **Dịch thủ công** từng ảnh (nút khi rê chuột vào ảnh) hoặc cả màn hình đang xem (`Alt+T`)
- **Xem nhanh bản gốc**: Rê chuột vào bong bóng thoại để làm mờ xem chữ gốc, hoặc bấm `Alt+H` để ẩn/hiện toàn bộ lớp dịch.
- **Bật/tắt theo từng trang web** ngay trong popup.
- **Chống lỗi CORS & Rate Limit**: Tải ảnh qua background service worker, hỗ trợ cache tránh tốn quota khi cuộn qua lại, tự retry khi gặp 429/503.

## Cài đặt vào Chrome / Edge

1. Mở trình duyệt và truy cập:
   - Chrome: `chrome://extensions`
   - Edge: `edge://extensions`
2. Bật **Developer mode** (Chế độ dành cho nhà phát triển) ở góc trên bên phải.
3. Bấm **Load unpacked** (Tải tiện ích đã giải nén).
4. Chọn thư mục **`F:\Works\manga-live-translator`**.
5. Ghim (Pin) icon **Manga Live Translator** lên thanh công cụ trình duyệt.

## Thiết lập Gemini API Key

1. Truy cập [Google AI Studio API Key](https://aistudio.google.com/apikey) để tạo API key (có gói miễn phí).
2. Bấm vào icon extension trên trình duyệt → dán key vào ô **Gemini API Key**.
3. Bấm **Kiểm tra** để xác nhận kết nối thành công.
4. Model mặc định là **`gemini-3.5-flash-lite`** (phản hồi ~1 giây, thay thế `gemini-2.5-flash` đã ngừng hỗ trợ). Khi bấm **Kiểm tra** hoặc **↻ Tải từ key**, extension sẽ **tự động lấy danh sách model thật khả dụng trên API key của bạn** và tự động chuyển model dự phòng (`gemini-3.1-flash-lite`, ...) nếu gặp lỗi 404, 503 quá tải hoặc timeout.

## Phím tắt & Thao tác

| Phím tắt | Chức năng |
| --- | --- |
| `Alt + T` | Dịch tất cả ảnh đang hiển thị trên màn hình |
| `Alt + A` | Bật / tắt chế độ tự động dịch khi cuộn |
| `Alt + H` | Ẩn / hiện lớp chữ tiếng Việt (xem ảnh gốc) |

> **Mẹo:** Trên thanh điều khiển nổi ở góc dưới bên phải, bạn có thể chuyển nhanh chế độ **Tự động / Thủ công**, bấm **Dịch trang**, ẩn/hiện lớp dịch, hoặc bấm `–` để thu gọn. Khi rê chuột vào từng ảnh, góc trên phải sẽ hiện nút **Dịch lại** hoặc **Gốc / Hiện**.

## Ghi chú về quyền riêng tư & hiệu năng

- API key chỉ được lưu cục bộ trong `chrome.storage.local` trên máy bạn và chỉ được gửi trực tiếp tới `generativelanguage.googleapis.com` qua header `x-goog-api-key`.
- Ảnh được nén JPEG (tối đa rộng `1600px`) trong trình duyệt trước khi gửi lên Gemini để tăng tốc độ và giảm băng thông.
- Cache lưu trong bộ nhớ phiên để bạn cuộn lên/xuống đọc lại không tốn thêm lượt gọi API.

## Kiểm thử (tùy chọn)

Nếu máy có cài Node.js:

```bash
node tests/utils.test.mjs
```
