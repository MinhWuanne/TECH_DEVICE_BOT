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
- Client Telegram Bot: trang chủ gọn trong một tin nhắn, danh mục, tìm kiếm tự nhiên theo nhiều từ (ví dụ SSD 480GB), lọc thuộc tính kỹ thuật động, danh sách kết quả gộp một tin nhắn, phân trang Inline Keyboard, chi tiết, yêu thích, lịch sử và yêu cầu báo giá.
- Audit log cho các thao tác catalog, giá và nhập dữ liệu.

Các phần chưa hoàn thiện trong MVP: nhận trực tiếp file Excel Telegram multipart, bộ phân tích mô tả tự động 448 dòng, thông báo hàng về, phân quyền chi tiết qua admin_permissions và kiểm thử end-to-end đầy đủ. Bộ lọc, yêu thích, lịch sử và luồng yêu cầu báo giá đã có phần triển khai nhưng vẫn cần nghiệm thu với DB và token Telegram thật. Không xem đây là bản production hoàn chỉnh.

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

Import preview/commit currently accept normalized JSON rows; direct workbook parsing is a follow-up task.

## Safety

- Do not run prisma db push, migrate reset, or destructive SQL on the existing database.
- Back up MariaDB before structural changes.
- Keep .env, tokens and passwords out of GitHub.
- Admin REST mutations are protected by API key plus registered Telegram admin ID.
