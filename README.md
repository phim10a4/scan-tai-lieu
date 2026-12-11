# Quét PDF

Web app chụp giấy tờ bằng điện thoại rồi xuất ra PDF. Mở bằng trình duyệt là dùng được, cài lên màn hình chính được như một app.

- Tự tìm mép giấy, tự chụp khi giữ yên máy, chụp liên tục nhiều trang
- Tự nắn thẳng ảnh chụp nghiêng, làm trắng nền, xóa bóng đổ
- 4 bộ lọc: Gốc, Tài liệu, Xám, Đen trắng
- Chế độ CCCD 2 mặt: ghép mặt trước và mặt sau vào 1 trang A4, đúng kích thước thật
- Đổi thứ tự trang bằng kéo thả, cắt góc thủ công có kính lúp, xoay, chụp lại
- Chọn khổ giấy (A4, Vừa ảnh, Letter) và dung lượng (Nhỏ, Vừa, Nét nhất), có ước tính dung lượng thật
- Xuất dạng **PDF** hoặc dạng **ảnh JPG** (mỗi trang một ảnh, đánh số theo trang)
- Gửi qua Zalo, email… bằng bảng chia sẻ của điện thoại, hoặc tải file về máy

**Miễn phí, không dùng API nào.** Mọi xử lý chạy ngay trên máy, tài liệu không gửi lên mạng. Sau lần mở đầu tiên, app dùng được cả khi không có mạng.

## Lưu ý

Tài liệu lưu trong bộ nhớ của trình duyệt trên máy đó. Xóa dữ liệu trình duyệt hoặc đổi máy thì mất danh sách tài liệu. Các file PDF đã tải về máy thì vẫn còn.

## Chạy thử trên máy tính

```bash
python3 -m http.server 8000
```

Rồi mở http://localhost:8000. Camera chỉ chạy trên `localhost` hoặc trang `https`.

## Đưa lên mạng (GitHub Pages)

Settings → Pages → Source: *Deploy from a branch* → Branch: `main`, thư mục `/ (root)` → Save. Sau 1–2 phút app có ở địa chỉ `https://<tên-tài-khoản>.github.io/Scan-tai-lieu/`.

Mỗi lần cập nhật code, tăng `VERSION` trong `sw.js` để điện thoại tải bản mới.

Khi tải về máy, tên file tự bỏ dấu ("Tai lieu…") vì Chrome không nhận tên có dấu khi tải. Khi gửi qua bảng chia sẻ thì tên vẫn giữ dấu.

## Cấu trúc

| File | Vai trò |
|---|---|
| `js/config.js` | Toàn bộ thông số chỉnh được (độ phân giải, thời gian tự chụp, bộ lọc, khổ giấy, mức dung lượng, nhóm phân loại) |
| `js/app.js` | Các màn hình và luồng sử dụng |
| `js/cv-worker.js` | Xử lý ảnh chạy nền: dò mép, nắn thẳng, bộ lọc, ghép CCCD |
| `js/pdf.js` | Tạo file PDF từ ảnh JPEG |
| `js/db.js` | Lưu tài liệu trên máy (IndexedDB) |
| `sw.js` | Cho phép dùng khi không có mạng |

Thư viện dùng kèm: [OpenCV.js](https://opencv.org) (Apache 2.0), [SortableJS](https://github.com/SortableJS/Sortable) (MIT), phông [Be Vietnam Pro](https://github.com/bettergui/BeVietnamPro) (OFL).
