import { Telegraf } from "telegraf";
import { prisma } from "../config/database";
import { money } from "../utils/text";
import { env } from "../config/env";
import { findActiveAdmin, canManageCatalog, canManagePrice, canManageStock } from "../services/access";
import { createBrand, createCategory, createProduct, getProduct, listProducts, setProductPrice, adjustStock, updateProductStatus } from "../services/catalog";

export function createAdminBot() {
  if (!env.adminBotToken) return null;
  const bot = new Telegraf(env.adminBotToken);

  bot.use(async (ctx, next) => {
    if (!ctx.from) return;
    const admin = await findActiveAdmin(ctx.from.id);
    if (!admin) {
      if ("reply" in ctx) await ctx.reply("Tài khoản Telegram chưa được cấp quyền quản trị. Hãy liên hệ Super Admin.");
      return;
    }
    (ctx as any).techAdmin = admin;
    return next();
  });

  bot.start(ctx => ctx.reply([
    "TECH DEVICE ADMIN",
    "",
    "/categories - Danh sách danh mục",
    "/brands - Danh sách thương hiệu",
    "/products [từ khóa] - Tìm sản phẩm",
    "/product ID - Chi tiết sản phẩm",
    "/addcategory Tên danh mục",
    "/addbrand Tên thương hiệu",
    "/addproduct ID_DANHMUC | Tên | Model | Part Number",
    "/price ID | HIDDEN/PUBLIC/ON_REQUEST | Giá",
    "/stock ID | IMPORT/EXPORT/ADJUSTMENT/RETURN/DAMAGE | Số lượng | Ghi chú",
    "/status ID | DRAFT/ACTIVE/INACTIVE/OUT_OF_STOCK/DISCONTINUED",
    "/quotes - Yêu cầu báo giá chờ xử lý",
    "/audit - Nhật ký quản trị"
  ].join("\n")));

  bot.command("categories", async ctx => {
    const { listCategories } = await import("../services/catalog");
    const rows = await listCategories();
    await ctx.reply(rows.map(x => `${x.id}: ${x.name}`).join("\n") || "Chưa có danh mục.");
  });

  bot.command("brands", async ctx => {
    const { listBrands } = await import("../services/catalog");
    const rows = await listBrands();
    await ctx.reply(rows.map(x => `${x.id}: ${x.name}`).join("\n") || "Chưa có thương hiệu.");
  });

  bot.command("addcategory", async ctx => {
    const admin = (ctx as any).techAdmin;
    if (!canManageCatalog(admin.admin_roles.code)) return ctx.reply("Bạn không có quyền quản lý danh mục.");
    const name = ctx.message.text.replace(/^\/addcategory\s*/i, "").trim();
    if (!name) return ctx.reply("Cú pháp: /addcategory Tên danh mục");
    const row = await createCategory({ name, adminId: admin.id });
    await ctx.reply(`Đã tạo danh mục #${row.id}: ${row.name}`);
  });

  bot.command("addbrand", async ctx => {
    const admin = (ctx as any).techAdmin;
    if (!canManageCatalog(admin.admin_roles.code)) return ctx.reply("Bạn không có quyền quản lý thương hiệu.");
    const name = ctx.message.text.replace(/^\/addbrand\s*/i, "").trim();
    if (!name) return ctx.reply("Cú pháp: /addbrand Tên thương hiệu");
    const row = await createBrand(name, admin.id);
    await ctx.reply(`Đã tạo thương hiệu #${row.id}: ${row.name}`);
  });

  bot.command("addproduct", async ctx => {
    const admin = (ctx as any).techAdmin;
    if (!canManageCatalog(admin.admin_roles.code)) return ctx.reply("Bạn không có quyền quản lý sản phẩm.");
    const parts = ctx.message.text.replace(/^\/addproduct\s*/i, "").split("|").map(x => x.trim());
    if (parts.length < 2 || !/^\d+$/.test(parts[0])) return ctx.reply("Cú pháp: /addproduct ID_DANHMUC | Tên | Model | Part Number");
    const [category, name, model, partNumber] = parts;
    const row = await createProduct({ categoryId: BigInt(category), name, model, partNumber, adminId: admin.id, status: "DRAFT" });
    await ctx.reply(`Đã tạo sản phẩm #${row.id}: ${row.name}\nTrạng thái: DRAFT (chưa công khai)`);
  });

  bot.command("products", async ctx => {
    const keyword = ctx.message.text.replace(/^\/products\s*/i, "").trim();
    const result = await listProducts({ q: keyword || undefined, page: 1, pageSize: 10 });
    await ctx.reply(result.items.map((p: any) => `#${p.id} ${p.name} [${p.status}]`).join("\n") || "Không có sản phẩm.");
  });

  bot.command("price", async ctx => {
    const admin = (ctx as any).techAdmin;
    if (!canManagePrice(admin.admin_roles.code)) return ctx.reply("Bạn không có quyền quản lý giá.");
    const [id, visibility, priceText] = ctx.message.text.replace(/^\/price\s*/i, "").split("|").map(x => x.trim());
    if (!/^\d+$/.test(id ?? "") || !["HIDDEN", "PUBLIC", "ON_REQUEST"].includes(visibility ?? "")) {
      return ctx.reply("Cú pháp: /price ID | HIDDEN/PUBLIC/ON_REQUEST | Giá");
    }
    const price = priceText ? Number(priceText) : undefined;
    if (visibility === "PUBLIC" && (!Number.isFinite(price) || price! < 0)) return ctx.reply("Giá PUBLIC cần là số không âm.");
    await setProductPrice({ productId: BigInt(id), visibility: visibility as any, price, adminId: admin.id });
    await ctx.reply(`Đã cập nhật giá sản phẩm #${id}: ${visibility}`);
  });

  bot.command("stock", async ctx => {
    const admin = (ctx as any).techAdmin;
    if (!canManageStock(admin.admin_roles.code)) return ctx.reply("Bạn không có quyền quản lý kho.");
    const [id, type, quantityText, ...noteParts] = ctx.message.text.replace(/^\/stock\s*/i, "").split("|").map(x => x.trim());
    const quantity = Number(quantityText);
    if (!/^\d+$/.test(id ?? "") || !["IMPORT", "EXPORT", "ADJUSTMENT", "RETURN", "DAMAGE"].includes(type ?? "") || !Number.isInteger(quantity) || quantity < 0) {
      return ctx.reply("Cú pháp: /stock ID | IMPORT/EXPORT/ADJUSTMENT/RETURN/DAMAGE | Số lượng | Ghi chú");
    }
    const result = await adjustStock({ productId: BigInt(id), type: type as any, quantity, note: noteParts.join(" | "), adminId: admin.id });
    await ctx.reply(`Đã cập nhật tồn kho #${id}: ${result.before} → ${result.after}`);
  });

  bot.command("activate", async ctx => {
    const admin = (ctx as any).techAdmin;
    if (!canManageCatalog(admin.admin_roles.code)) return ctx.reply("Bạn không có quyền.");
    const id = ctx.message.text.replace(/^\/activate\s*/i, "").trim();
    if (!/^\d+$/.test(id)) return ctx.reply("Cú pháp: /activate ID");
    const { updateProductStatus } = await import("../services/catalog");
    await updateProductStatus(BigInt(id), "ACTIVE", admin.id);
    await ctx.reply(`Đã công khai sản phẩm #${id}.`);
  });

  bot.command("product", async ctx => {
    const id = ctx.message.text.replace(/^\/product\s*/i, "").trim();
    if (!/^\d+$/.test(id)) return ctx.reply("Cú pháp: /product ID");
    const product = await getProduct(BigInt(id));
    if (!product) return ctx.reply("Không tìm thấy sản phẩm.");
    const identifiers = product.product_identifiers.map((item: any) => `- ${item.identifier_type}: ${item.identifier_value}`).join("\n");
    const attributes = product.product_attribute_values.map((item: any) => {
      const value = item.value_text ?? item.value_number ?? item.value_boolean;
      return value === null || value === undefined ? "" : `- ${item.product_attributes.name}: ${value}`;
    }).filter(Boolean).join("\n");
    const price = product.product_prices as { price_visibility?: string; price?: unknown } | null;
    const priceText = price?.price === null || price?.price === undefined ? "Chưa có số tiền" : money(price.price);
    const message = [
      `#${product.id} · ${product.name}`,
      `Danh mục: ${product.categories.name}`,
      `Thương hiệu: ${product.brands?.name ?? "Chưa cập nhật"}`,
      `Model: ${product.model ?? "Chưa cập nhật"}`,
      `Trạng thái: ${product.status}`,
      `Tồn kho: ${product.total_stock}`,
      `Giá: ${price?.price_visibility ?? "HIDDEN"} · ${priceText}`,
      "",
      "MÃ ĐỊNH DANH",
      identifiers || "Chưa có",
      "",
      "THUỘC TÍNH",
      attributes || "Chưa có",
      "",
      "MÔ TẢ NGUỒN",
      String(product.description ?? "Chưa có").slice(0, 900)
    ].join("\n");
    return ctx.reply(message.slice(0, 3900));
  });

  bot.command("status", async ctx => {
    const admin = (ctx as any).techAdmin;
    if (!canManageCatalog(admin.admin_roles.code)) return ctx.reply("Bạn không có quyền quản lý sản phẩm.");
    const [id, status] = ctx.message.text.replace(/^\/status\s*/i, "").split("|").map(value => value.trim());
    const allowed = ["DRAFT", "ACTIVE", "INACTIVE", "OUT_OF_STOCK", "DISCONTINUED"];
    if (!/^\d+$/.test(id ?? "") || !allowed.includes(status ?? "")) {
      return ctx.reply("Cú pháp: /status ID | DRAFT/ACTIVE/INACTIVE/OUT_OF_STOCK/DISCONTINUED");
    }
    await updateProductStatus(BigInt(id), status, admin.id);
    return ctx.reply(`Đã cập nhật trạng thái sản phẩm #${id}: ${status}`);
  });

  bot.command("quotes", async ctx => {
    const rows = await prisma.quote_requests.findMany({
      where: { status: "PENDING" },
      include: { customers: true, quote_request_items: true },
      orderBy: { created_at: "asc" },
      take: 10
    });
    if (!rows.length) return ctx.reply("Không có yêu cầu báo giá đang chờ.");
    const message = rows.map((row, index) => {
      const items = row.quote_request_items.map(item => `${item.product_name_snapshot} × ${item.quantity}`).join("; ");
      return `${index + 1}. ${row.quote_code} · ${row.customers.full_name ?? row.customer_name ?? "Khách hàng"}\n${items}\nLiên hệ: ${row.customer_phone ?? row.customers.phone ?? "Chưa có"}\nNội dung: ${row.message ?? "—"}`;
    }).join("\n\n────────────\n\n");
    return ctx.reply(`YÊU CẦU BÁO GIÁ CHỜ XỬ LÝ (tối đa 10)\n\n${message.slice(0, 3600)}`);
  });

  bot.command("audit", async ctx => {
    const rows = await prisma.audit_logs.findMany({
      include: { app_admins: true },
      orderBy: { created_at: "desc" },
      take: 10
    });
    if (!rows.length) return ctx.reply("Chưa có nhật ký quản trị.");
    const message = rows.map((row, index) =>
      `${index + 1}. ${row.action} · ${row.entity_type} #${row.entity_id ?? "—"}\nAdmin: ${row.app_admins?.full_name ?? row.app_admins?.username ?? "System"}\n${row.description ?? "—"}\n${row.created_at.toLocaleString("vi-VN")}`
    ).join("\n\n");
    return ctx.reply(`NHẬT KÝ QUẢN TRỊ MỚI NHẤT\n\n${message.slice(0, 3600)}`);
  });

  bot.catch(async (error, ctx) => {
    console.error("Admin Bot Error:", error);

    await ctx.reply("Đã xảy ra lỗi. Vui lòng thử lại sau.");
  });
  return bot;
}
