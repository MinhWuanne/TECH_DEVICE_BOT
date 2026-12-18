# TECH_DEVICE_BOT

Backend quản lý catalog thiết bị công nghệ và hai Telegram Bot dùng chung MariaDB.

## Kiến trúc hiện tại

- Fastify API + Prisma 6 + MariaDB.
- Bootstrap additive: tạo role/kho mặc định và bổ sung dữ liệu còn thiếu; không reset hoặc xóa dữ liệu.
- Catalog chuẩn hóa theo sản phẩm, họ sản phẩm, thuộc tính kỹ thuật, mã định danh, từ khóa tìm kiếm, nguồn gốc và trạng thái rà soát.
- Giá: `HIDDEN`, `PUBLIC`, `ON_REQUEST`.
- Kho: nhập, xuất, điều chỉnh, trả hàng, hư hỏng; mọi thay đổi ghi inventory movement.
- Admin Telegram Bot: danh mục, thương hiệu, tìm và tạo sản phẩm, quản lý giá/tồn kho, kích hoạt sản phẩm.
- Client Telegram Bot: tìm kiếm nhiều từ khóa, tên/Model/P/N/brand/thuộc tính/từ khóa SEO; bộ lọc theo danh mục; 5 sản phẩm mỗi trang; chi tiết, yêu thích, lịch sử và yêu cầu báo giá.
- API công khai chỉ trả sản phẩm ACTIVE qua DTO riêng; API quản trị yêu cầu API key và Telegram admin ID.
- Đồng bộ Excel theo SKU catalog ổn định; không gộp theo tên hoặc P/N, không xóa sản phẩm, không ghi đè giá/tồn kho hiện có.
- Audit log cho các thao tác quản trị.

Các tính năng vẫn cần nghiệm thu thực tế với MariaDB và token Telegram: import/exports, lọc theo từng nhóm, yêu thích, lịch sử và yêu cầu báo giá. Đây chưa phải tuyên bố production-ready.

## Yêu cầu

- Node.js 22+
- MariaDB 10.4+
- npm

## Cài đặt trên Windows

1. Mở XAMPP và bật MySQL/MariaDB.
2. Sử dụng database `tech_device_bot` hiện có; không reset database.
3. Mở PowerShell tại thư mục dự án:

```powershell
npm install
Copy-Item .env.example .env
```

4. Điền `.env` với `DATABASE_URL`, token bot và Telegram ID quản trị. Không chia sẻ hoặc commit file `.env`.
5. Sinh Prisma Client và kiểm tra:

```powershell
npx prisma generate
npx prisma validate
npm run build
```

6. Chạy:

```powershell
npm run dev
```

API health: http://localhost:3000/api/health

## Đồng bộ catalog từ workbook đầy đủ

Đặt file `TECH_DEVICE_BOT_Catalog_chuan_hoa_thiet_ke_day_du.xlsx` tại thư mục gốc dự án, cùng cấp với `package.json`.

Workbook cần có các sheet: `SAN_PHAM_CHUAN`, `THUOC_TINH_SP`, `MA_DINH_DANH`, `TU_KHOA_TIM_KIEM`, `NGUON_GOC`.

### Bước 1 – chạy thử, không ghi database

```powershell
npx tsx scripts/import-normalized-products.ts
```

Lệnh dry-run kiểm tra số sản phẩm, thuộc tính, mã định danh, từ khóa và cờ rà soát. Nó không kết nối để ghi dữ liệu.

### Bước 2 – sao lưu MariaDB

Mở PowerShell và tạo bản sao lưu trước khi đồng bộ:

```powershell
mysqldump -u root -p tech_device_bot > tech_device_bot_before_catalog_import.sql
```

Nếu MariaDB không đặt mật khẩu root, bỏ `-p` theo cấu hình máy.

### Bước 3 – đồng bộ sau khi kiểm tra

```powershell
npx tsx scripts/import-normalized-products.ts --commit
```

Quy tắc đồng bộ:

- Dùng `product_id` trong workbook làm SKU ổn định nếu `sku_internal` trống; hỗ trợ ghép bản ghi cũ theo SKU `NLS-xxxx`.
- Không dùng tên hoặc P/N để gộp hai sản phẩm. Mã định danh trùng sản phẩm khác được ghi nhận xung đột và không làm mất sản phẩm.
- Nhập thuộc tính từ `THUOC_TINH_SP`, giữ metadata nguồn/xác minh trong `value_json`.
- Nhập mã định danh từ `MA_DINH_DANH` và từ khóa SEO từ `TU_KHOA_TIM_KIEM`.
- Tình trạng, bảo hành, họ sản phẩm và cờ rà soát được lưu riêng.
- Giá và tồn kho hiện có không bị ghi đè. Sản phẩm mới nhận tồn kho từ workbook (hiện mặc định 0) và chế độ giá theo workbook.
- Không xóa sản phẩm, không chạy `prisma db push`, `migrate reset` hoặc SQL phá hủy dữ liệu.

**Lưu ý:** thuộc tính có `verification_status = NEEDS_REVIEW` vẫn là dữ liệu trích xuất cần kiểm tra, không phải thông số đã xác minh độc lập. Không tự điền các trường nguồn để trống.

## Tạo Telegram Bots

Tạo hai bot riêng bằng @BotFather:
- Admin: token đặt vào `ADMIN_BOT_TOKEN`
- Client: token đặt vào `CLIENT_BOT_TOKEN`

Đặt Telegram numeric user ID quản trị vào `ADMIN_TELEGRAM_IDS` (nhiều ID phân cách bằng dấu phẩy). Bootstrap sẽ cấp role theo cấu hình. Không gửi token trong chat hoặc commit Git.

## Admin Bot commands

- `/start`
- `/categories`
- `/brands`
- `/products [từ khóa]`
- `/product ID`
- `/status ID | DRAFT/ACTIVE/INACTIVE/OUT_OF_STOCK/DISCONTINUED`
- `/quotes`
- `/audit`
- `/addcategory Tên danh mục`
- `/addbrand Tên thương hiệu`
- `/addproduct ID_DANHMUC | Tên | Model | Part Number`
- `/price ID | HIDDEN/PUBLIC/ON_REQUEST | Giá`
- `/stock ID | IMPORT/EXPORT/ADJUSTMENT/RETURN/DAMAGE | Số lượng | Ghi chú`
- `/activate ID`

Sản phẩm tạo thủ công mặc định DRAFT, giá mặc định HIDDEN. Chỉ công khai khi quản trị viên kích hoạt.

## Client Bot commands

- `/start`
- `/categories`
- `/search từ_khóa`
- `/product ID`
- `/help`

## REST API

Public:
- GET `/api/health`
- GET `/api/health/database`
- GET `/api/categories`
- GET `/api/brands`
- GET `/api/products` – chỉ sản phẩm ACTIVE, dữ liệu đã lọc.
- GET `/api/products/:id` – chi tiết công khai.
- GET `/api/public/products` – alias tương thích.

Admin routes require both headers:
- `x-admin-api-key: ADMIN_API_KEY`
- `x-telegram-user-id: Telegram ID of an active app_admin`

Admin catalog routes:
- GET `/api/admin/products`
- GET `/api/admin/products/:id`
- POST `/api/admin/categories`
- POST `/api/admin/brands`
- POST `/api/admin/products`
- PATCH `/api/admin/products/:id/status`
- PUT `/api/admin/products/:id/price`
- POST `/api/admin/products/:id/stock`
- GET `/api/admin/dashboard`
- GET `/api/admin/products/export`
- POST `/api/admin/products/import/preview`
- POST `/api/admin/products/import/commit`

## An toàn dữ liệu

- Không chạy `prisma db push`, `prisma migrate reset` hoặc SQL xóa dữ liệu trên database đang sử dụng.
- Sao lưu MariaDB trước khi import hoặc thay đổi cấu trúc.
- Giữ `.env`, token và mật khẩu ngoài Git.
- API quản trị yêu cầu đồng thời API key và Telegram admin đã đăng ký.
- API khách hàng không trả số tiền của sản phẩm có giá HIDDEN hoặc ON_REQUEST.
