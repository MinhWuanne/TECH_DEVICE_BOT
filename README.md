# TECH_DEVICE_BOT

Backend quản lý danh mục thiết bị công nghệ và hai Telegram Bot dùng chung MariaDB.

## Hiện có trong nhánh MVP

- Fastify API + Prisma 6 + MariaDB.
- Bootstrap additive: tạo role, kho mặc định, bổ sung danh mục còn thiếu; không reset/xóa dữ liệu.
- Danh mục, thương hiệu, tạo sản phẩm ở trạng thái DRAFT.
- Tìm kiếm theo tên, model, mô tả và identifier.
- Quản lý giá HIDDEN / PUBLIC / ON_REQUEST.
- Nhập, xuất, điều chỉnh tồn kho và ghi inventory movement.
- Excel export; import workflow có preview/commit nhận danh sách rows JSON.
- Admin Telegram Bot: danh mục, thương hiệu, tìm sản phẩm, tạo danh mục/thương hiệu/sản phẩm, giá, tồn kho, kích hoạt sản phẩm.
- Client Telegram Bot: trang chủ gọn, tìm kiếm theo tên/Model/P/N/thương hiệu/danh mục/thuộc tính, lọc kỹ thuật, kết quả gọn 5 sản phẩm mỗi trang, thông số nhận diện nhanh, chi tiết có P/N/cam kết/mô tả gốc, yêu thích, lịch sử và báo giá.
- Bộ đồng bộ catalog từ `Book1_CHUAN_HOA_V2.xlsx`: cập nhật tên hiển thị, danh mục, thương hiệu, P/N, mô tả gốc và thuộc tính kỹ thuật; không xóa sản phẩm, không ghi đè giá/tồn kho hiện có.
- Audit log cho các thao tác catalog, giá và nhập dữ liệu.

Các phần chưa hoàn thiện trong MVP: nhận trực tiếp file Excel Telegram multipart, thông báo hàng về, phân quyền chi tiết qua admin_permissions và kiểm thử end-to-end đầy đủ. Bộ lọc, yêu thích, lịch sử và luồng yêu cầu báo giá đã có phần triển khai nhưng vẫn cần nghiệm thu với DB và token Telegram thật. Không xem đây là bản production hoàn chỉnh.

## Yêu cầu

- Node.js 22+
- MariaDB 10.4+
- npm

## Cài đặt trên Windows

1. Mở XAMPP và bật MySQL/MariaDB.
2. Tạo database tech_device_bot và chạy SQL schema ban đầu đã sử dụng cho dự án.
3. Mở PowerShell tại thư mục dự án:

```powershell
npm install
Copy-Item .env.example .env
```

4. Sửa .env với DATABASE_URL, token bot và Telegram ID. Không chia sẻ hoặc commit file .env.
5. Sinh Prisma Client và kiểm tra:

```powershell
npx prisma generate
npx prisma validate
```

6. Chạy:

```powershell
npm run dev
```

API health: http://localhost:3000/api/health

## Đồng bộ danh mục từ Excel đã chuẩn hóa

1. Tải file `Book1_CHUAN_HOA_V2.xlsx` đã được chuẩn hóa và đặt ngay trong thư mục gốc dự án (cùng cấp với `package.json`).
2. Chạy thử để xem số lượng sản phẩm, danh mục, thương hiệu và thuộc tính sẽ được đồng bộ; lệnh này chưa ghi dữ liệu:

```powershell
npx tsx scripts/import-normalized-products.ts
```

3. Chỉ sau khi xem báo cáo DRY RUN và sao lưu MariaDB, mới chạy lệnh ghi dữ liệu:

```powershell
npx tsx scripts/import-normalized-products.ts --commit
```

Script ghép sản phẩm theo SKU cũ `NLS-xxxx`, sau đó dùng P/N hoặc tên để đối chiếu. Sản phẩm đã có sẽ được cập nhật tên/danh mục/thông tin; sản phẩm chưa có sẽ được tạo. Giá đang có và số lượng tồn kho đang có được giữ nguyên. Sản phẩm mới có giá HIDDEN và tồn kho 0. Các mục chưa phân loại sẽ được chuyển vào nhóm phù hợp hoặc `Sản phẩm khác`, không tạo danh mục `Chưa xác định`.

## Tạo Telegram Bots

Tạo hai bot riêng bằng @BotFather:
- Tech Device Admin: token đặt vào ADMIN_BOT_TOKEN
- Tech Device Store: token đặt vào CLIENT_BOT_TOKEN

Lấy Telegram numeric user ID của người quản trị, đặt vào ADMIN_TELEGRAM_IDS (có thể nhiều ID, phân cách bằng dấu phẩy). Khởi động lại backend; bootstrap sẽ thêm các ID này vào role SUPER_ADMIN. Không gửi token vào chat hoặc commit Git.

## Admin Bot commands

- /start
- /categories
- /brands
- /products [từ khóa]
- /addcategory Tên danh mục
- /addbrand Tên thương hiệu
- /addproduct ID_DANHMUC | Tên | Model | Part Number
- /price ID | HIDDEN/PUBLIC/ON_REQUEST | Giá
- /stock ID | IMPORT/EXPORT/ADJUSTMENT/RETURN/DAMAGE | Số lượng | Ghi chú
- /activate ID

Sản phẩm tạo mới mặc định DRAFT, giá mặc định HIDDEN. Chỉ /activate mới công khai sản phẩm.

## Client Bot commands

- /start
- /categories
- /search từ_khóa
- /product ID
- /help

## REST API

Public:
- GET /api/health
- GET /api/health/database
- GET /api/categories
- GET /api/brands
- GET /api/products
- GET /api/public/products

Admin routes require both headers:
- x-admin-api-key: ADMIN_API_KEY
- x-telegram-user-id: Telegram ID of an active app_admin

Routes:
- POST /api/admin/categories
- POST /api/admin/brands
- POST /api/admin/products
- PATCH /api/admin/products/:id/status
- PUT /api/admin/products/:id/price
- POST /api/admin/products/:id/stock
- GET /api/admin/dashboard
- GET /api/admin/products/export
- POST /api/admin/products/import/preview
- POST /api/admin/products/import/commit

Import preview/commit API accepts normalized JSON rows; the dedicated local workbook sync is available through the script above.

## Safety

- Do not run prisma db push, migrate reset, or destructive SQL on the existing database.
- Back up MariaDB before structural changes.
- Keep .env, tokens and passwords out of GitHub.
- Admin REST mutations are protected by API key plus registered Telegram admin ID.
