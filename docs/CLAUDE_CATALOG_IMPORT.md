# Tích hợp catalog phân loại từ Claude

## Nguồn dữ liệu
Đặt file HTML `Tra cứu hàng hóa CNTT.html` vào thư mục gốc dự án hoặc truyền đường dẫn file cho script. Script đọc mảng dữ liệu `const D = [...]` do artifact tạo ra; không phụ thuộc giao diện HTML.

## Kiểm tra trước khi nhập (mặc định)
```powershell
npx tsx scripts/import-claude-catalog.ts ".\Tra cứu hàng hóa CNTT.html"
```

## Ghi dữ liệu
Chỉ chạy sau khi đã sao lưu MariaDB và xem báo cáo dry-run:
```powershell
npx tsx scripts/import-claude-catalog.ts ".\Tra cứu hàng hóa CNTT.html" --commit
```

## Nguyên tắc an toàn
- Không reset database, không xóa sản phẩm/danh mục hiện có.
- Tạo cây danh mục cấp 1/cấp 2; sản phẩm được gắn vào danh mục cấp 2.
- Mã SKU đồng bộ được tạo từ hash của nội dung nguồn, không sử dụng trường `i` (chỉ số thứ tự) làm ID.
- P/N và mã thay thế chỉ được gắn nếu chưa thuộc sản phẩm khác; xung đột được báo cáo và bỏ qua, không tự gộp.
- Giá và tồn kho hiện có không bị ghi đè. Sản phẩm mới có giá ẩn và tồn kho 0.
- Tình trạng trống được đặt mặc định là “Mới 100%”; giá trị tình trạng có sẵn được giữ nguyên.
- Dòng “UPS BH 36 tháng Cấp CO/CQ” được nhận diện là ghi chú/dịch vụ và loại khỏi catalog.
- Các trường bảo hành, xuất xứ, ghi chú và thông số chỉ được nhập khi nguồn có dữ liệu.

## Lưu ý
Script không tự đoán ghép những bản ghi với sản phẩm cũ chỉ vì trùng tên hoặc P/N. Các bản ghi cũ đã được nhập bằng SKU khác có thể cần một bước đối soát riêng để tránh tạo bản sao. Hãy kiểm tra số lượng sản phẩm và xung đột trong báo cáo trước khi đưa bot vào sử dụng.
