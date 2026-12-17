import { Telegraf } from "telegraf";
import { env } from "../config/env";
import { findActiveAdmin, canManageCatalog, canManagePrice, canManageStock } from "../services/access";
import { createBrand, createCategory, createProduct, listProducts, setProductPrice, adjustStock } from "../services/catalog";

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

  bot.start(ctx => ctx.reply(
    "TECH DEVICE ADMIN\n\n/categories - Danh sách danh mục\n/brands - Danh sách thương hiệu\n/products [từ khóa] - Tìm sản phẩm\n/addcategory Tên danh mục\n/addbrand Tên thương hiệu\n/addproduct ID_DANHMUC | Tên | Model | Part Number\n/price ID | HIDDEN/PUBLIC/ON_REQUEST | Giá\n/stock ID | IMPORT/EXPORT/ADJUSTMENT/RETURN/DAMAGE | Số lượng | Ghi chú"
  ));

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

  bot.catch((error, ctx) => {
    console.error("Admin bot error", error);
    return ctx.reply("Đã xảy ra lỗi. Vui lòng kiểm tra log Backend hoặc thử lại.");
  });
  return bot;
}
