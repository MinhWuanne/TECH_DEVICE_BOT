import { Telegraf, Markup } from "telegraf";
import { prisma } from "../config/database";
import { env } from "../config/env";
import { getProduct, listCategories, listProducts } from "../services/catalog";
import { money } from "../utils/text";

export function createClientBot() {
  if (!env.clientBotToken) return null;
  const bot = new Telegraf(env.clientBotToken);

  bot.start(async ctx => {
    await prisma.customers.upsert({
      where: { telegram_id: BigInt(ctx.from.id) },
      update: { username: ctx.from.username ?? null, full_name: [ctx.from.first_name, ctx.from.last_name].filter(Boolean).join(" ") },
      create: { telegram_id: BigInt(ctx.from.id), username: ctx.from.username ?? null,
        full_name: [ctx.from.first_name, ctx.from.last_name].filter(Boolean).join(" ") }
    });
    await ctx.reply("Chào mừng bạn đến với Tech Device Store!\n\nDùng /categories để xem danh mục, /search từ_khóa để tìm sản phẩm.");
  });

  bot.command("categories", async ctx => {
    const categories = await listCategories();
    if (!categories.length) return ctx.reply("Hiện chưa có danh mục sản phẩm.");
    const buttons = categories.slice(0, 40).map(c => [Markup.button.callback(c.name, `cat:${c.id}`)]);
    await ctx.reply("Danh mục sản phẩm:", Markup.inlineKeyboard(buttons));
  });

  bot.action(/^cat:(\d+)$/, async ctx => {
    const categoryId = BigInt(ctx.match[1]);
    const result = await listProducts({ categoryId, status: "ACTIVE", page: 1, pageSize: 10 });
    await ctx.answerCbQuery();
    if (!result.items.length) return ctx.reply("Danh mục này chưa có sản phẩm đang kinh doanh.");
    for (const p of result.items) {
      await ctx.reply(`📦 ${p.name}\nModel: ${p.model ?? "Chưa cập nhật"}\nMã: ${p.product_identifiers.map(x => x.identifier_value).join(", ") || "Chưa cập nhật"}\nTồn kho: ${p.product_inventory.reduce((n, x) => n + x.quantity, 0)}\nGiá: ${p.product_prices?.price_visibility === "PUBLIC" ? money(p.product_prices.price) : p.product_prices?.price_visibility === "ON_REQUEST" ? "Báo giá theo yêu cầu" : "Liên hệ"}\nID: ${p.id}`);
    }
  });

  bot.command("search", async ctx => {
    const keyword = ctx.message.text.replace(/^\/search\s*/i, "").trim();
    if (!keyword) return ctx.reply("Cú pháp: /search mã_sản_phẩm_hoặc_từ_khóa");
    const result = await listProducts({ q: keyword, status: "ACTIVE", page: 1, pageSize: 10 });
    await prisma.customer_search_history.create({
      data: { customer_id: (await prisma.customers.findUniqueOrThrow({ where: { telegram_id: BigInt(ctx.from.id) } })).id,
        keyword, result_count: result.total }
    });
    if (!result.items.length) return ctx.reply("Không tìm thấy sản phẩm phù hợp.");
    for (const p of result.items) {
      const stock = p.product_inventory.reduce((n, x) => n + x.quantity, 0);
      const price = p.product_prices?.price_visibility === "PUBLIC" ? money(p.product_prices.price)
        : p.product_prices?.price_visibility === "ON_REQUEST" ? "Báo giá theo yêu cầu" : "Liên hệ";
      await ctx.reply(`📦 ${p.name}\nModel: ${p.model ?? "—"}\nMã: ${p.product_identifiers.map(x => x.identifier_value).join(", ") || "—"}\nTồn kho: ${stock}\nGiá: ${price}\nID: ${p.id}`);
    }
  });

  bot.command("product", async ctx => {
    const idText = ctx.message.text.replace(/^\/product\s*/i, "").trim();
    if (!/^\d+$/.test(idText)) return ctx.reply("Cú pháp: /product ID");
    const product = await getProduct(BigInt(idText), true);
    if (!product) return ctx.reply("Không tìm thấy sản phẩm hoặc sản phẩm chưa được công khai.");
    await ctx.reply(`📦 ${product.name}\nDanh mục: ${product.categories.name}\nThương hiệu: ${product.brands?.name ?? "—"}\nModel: ${product.model ?? "—"}\nThông tin: ${product.description ?? "Chưa cập nhật"}\nTồn kho: ${product.total_stock}\nGiá: ${product.product_prices?.price_visibility === "PUBLIC" ? money(product.product_prices.price) : product.product_prices?.price_visibility === "ON_REQUEST" ? "Báo giá theo yêu cầu" : "Liên hệ"}`);
  });

  bot.command("help", ctx => ctx.reply("/categories - Danh mục\n/search từ_khóa - Tìm sản phẩm\n/product ID - Chi tiết sản phẩm"));
  // Log handler errors and notify the customer instead of silently failing.
  bot.catch((error, ctx) => {
    console.error("Client bot error:", error);
    void ctx.reply("Đã xảy ra lỗi khi xử lý yêu cầu. Vui lòng thử lại sau.").catch(replyError => {
      console.error("Client bot error notification failed:", replyError);
    });
  });

  return bot;
}
