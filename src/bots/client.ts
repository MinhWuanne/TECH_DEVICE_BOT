import { Telegraf, Markup } from "telegraf";
import { prisma } from "../config/database";
import { env } from "../config/env";
import { getCategoryFilters, getProduct, listCategories, listProducts, type ProductAttributeFilter } from "../services/catalog";
import { money } from "../utils/text";

type ClientState = {
  mode?: "search" | "quote";
  categoryId?: bigint;
  keyword?: string;
  page?: number;
  filters?: ProductAttributeFilter[];
  filterOptions?: Map<string, string[]>;
  quoteProductId?: bigint;
};
const states = new Map<number, ClientState>();

const escapeHtml = (value: unknown) => String(value ?? "—").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const mainMenu = () => Markup.inlineKeyboard([
  [Markup.button.callback("🔎 Tìm sản phẩm", "menu:search"), Markup.button.callback("📂 Danh mục", "menu:categories")],
  [Markup.button.callback("🧾 Yêu cầu báo giá", "menu:quote"), Markup.button.callback("❤️ Yêu thích", "menu:favorites")],
  [Markup.button.callback("🕘 Lịch sử tìm kiếm", "menu:history"), Markup.button.callback("ℹ️ Hướng dẫn", "menu:help")]
]);

async function ensureCustomer(telegramId: number, profile?: { username?: string; first_name?: string; last_name?: string }) {
  const fullName = [profile?.first_name, profile?.last_name].filter(Boolean).join(" ") || null;
  return prisma.customers.upsert({
    where: { telegram_id: BigInt(telegramId) },
    update: { username: profile?.username ?? null, ...(fullName ? { full_name: fullName } : {}) },
    create: { telegram_id: BigInt(telegramId), username: profile?.username ?? null, full_name: fullName }
  });
}

function priceLabel(product: any) {
  const price = product.product_prices;
  if (price?.price_visibility === "PUBLIC" && price.price !== null) return money(price.price);
  if (price?.price_visibility === "ON_REQUEST") return "Báo giá theo yêu cầu";
  return "Liên hệ";
}

function stockOf(product: any) {
  return (product.product_inventory ?? []).reduce((sum: number, row: any) => sum + row.quantity, 0);
}

function productText(product: any) {
  const ids = (product.product_identifiers ?? []).map((item: any) => item.identifier_value).join(", ") || "Chưa cập nhật";
  return [
    `<b>${escapeHtml(product.name)}</b>`,
    `Danh mục: ${escapeHtml(product.categories?.name)}`,
    `Thương hiệu: ${escapeHtml(product.brands?.name)}`,
    `Model: ${escapeHtml(product.model)}`,
    `Mã sản phẩm: ${escapeHtml(ids)}`,
    `Tồn kho: <b>${stockOf(product)}</b>`,
    `Giá: <b>${escapeHtml(priceLabel(product))}</b>`
  ].join("\n");
}

export function createClientBot() {
  if (!env.clientBotToken) return null;
  const bot = new Telegraf(env.clientBotToken);

  bot.start(async ctx => {
    await ensureCustomer(ctx.from.id, ctx.from);
    states.delete(ctx.from.id);
    await ctx.reply(
      `<b>NHATLINH AI SUPPORT</b>\n\nXin chào ${escapeHtml(ctx.from.first_name)}! 👋\nTra cứu máy chủ, linh kiện, thiết bị mạng và các sản phẩm công nghệ ngay tại đây.\n\nChọn chức năng bạn cần:`,
      { parse_mode: "HTML", ...mainMenu() }
    );
  });

  bot.command("help", async ctx => ctx.reply(
    "Bạn có thể dùng các nút menu để tìm kiếm, lọc theo thông số, xem chi tiết, lưu yêu thích và gửi yêu cầu báo giá.\n\nLệnh nhanh: /start, /categories, /search từ_khóa",
    mainMenu()
  ));
  bot.command("categories", async ctx => {
    const categories = await listCategories();
    const buttons = categories.slice(0, 40).map(c => [Markup.button.callback(`${c.name} (${c._count.products})`, `cat:${c.id}`)]);
    await ctx.reply("📂 <b>DANH MỤC SẢN PHẨM</b>", { parse_mode: "HTML", ...Markup.inlineKeyboard([...buttons, [Markup.button.callback("🏠 Trang chủ", "menu:home")]]) });
  });

  bot.action("menu:home", async ctx => {
    await ctx.answerCbQuery();
    await ctx.reply("🏠 <b>TRANG CHỦ</b>\nChọn chức năng bạn cần:", { parse_mode: "HTML", ...mainMenu() });
  });
  bot.action("menu:search", async ctx => {
    states.set(ctx.from.id, { mode: "search", page: 1, filters: [] });
    await ctx.answerCbQuery();
    await ctx.reply("🔎 Gửi tên sản phẩm, Model hoặc Part Number bạn muốn tìm.");
  });
  bot.action("menu:categories", async ctx => {
    await ctx.answerCbQuery();
    const categories = await listCategories();
    const buttons = categories.slice(0, 40).map(c => [Markup.button.callback(`${c.name} · ${c._count.products}`, `cat:${c.id}`)]);
    await ctx.reply("📂 <b>Chọn danh mục sản phẩm</b>", { parse_mode: "HTML", ...Markup.inlineKeyboard([...buttons, [Markup.button.callback("🏠 Trang chủ", "menu:home")]]) });
  });
  bot.action("menu:quote", async ctx => {
    await ctx.answerCbQuery();
    await ctx.reply("Để yêu cầu báo giá, hãy mở một sản phẩm rồi chọn nút “Yêu cầu báo giá”.");
  });
  bot.action("menu:favorites", async ctx => {
    await ctx.answerCbQuery();
    const customer = await ensureCustomer(ctx.from.id, ctx.from);
    const rows = await prisma.customer_favorites.findMany({
      where: { customer_id: customer.id, products: { status: "ACTIVE", deleted_at: null } },
      include: { products: { include: { categories: true, brands: true, product_prices: true, product_inventory: true, product_identifiers: true } } },
      orderBy: { created_at: "desc" }, take: 10
    });
    if (!rows.length) return ctx.reply("Bạn chưa lưu sản phẩm yêu thích nào.", mainMenu());
    for (const row of rows) await ctx.reply(productText(row.products), { parse_mode: "HTML", ...Markup.inlineKeyboard([[Markup.button.callback("Xem chi tiết", `p:${row.product_id}`), Markup.button.callback("Bỏ yêu thích", `fav:${row.product_id}`)]]) });
  });
  bot.action("menu:history", async ctx => {
    await ctx.answerCbQuery();
    const customer = await ensureCustomer(ctx.from.id, ctx.from);
    const rows = await prisma.customer_search_history.findMany({ where: { customer_id: customer.id }, orderBy: { created_at: "desc" }, take: 8 });
    if (!rows.length) return ctx.reply("Bạn chưa có lịch sử tìm kiếm.", mainMenu());
    const buttons = rows.map(row => [Markup.button.callback(`🔎 ${row.keyword.slice(0, 45)} · ${row.result_count}`, `hist:${encodeURIComponent(row.keyword).slice(0, 40)}`)]);
    await ctx.reply("🕘 <b>LỊCH SỬ TÌM KIẾM</b>", { parse_mode: "HTML", ...Markup.inlineKeyboard([...buttons, [Markup.button.callback("🏠 Trang chủ", "menu:home")]]) });
  });
  bot.action("menu:help", async ctx => {
    await ctx.answerCbQuery();
    await ctx.reply("🔎 Tìm theo tên, Model hoặc Part Number.\n📂 Chọn danh mục để lọc thông số phù hợp.\n📦 Tồn kho hiển thị bằng số thực tế, kể cả 0.\n💬 Giá chỉ hiển thị khi được công khai.\n🧾 Có thể gửi yêu cầu báo giá từ trang chi tiết sản phẩm.", mainMenu());
  });

  async function showResults(ctx: any, userId: number, page = 1) {
    const state = states.get(userId) ?? {};
    const result = await listProducts({ q: state.keyword, categoryId: state.categoryId, attributeFilters: state.filters, status: "ACTIVE", page, pageSize: 5 });
    state.page = page;
    states.set(userId, state);
    if (!result.items.length) return ctx.reply("Không tìm thấy sản phẩm phù hợp. Bạn có thể xóa bộ lọc hoặc thử từ khóa khác.", Markup.inlineKeyboard([[Markup.button.callback("Xóa bộ lọc", "filter:clear"), Markup.button.callback("🏠 Trang chủ", "menu:home")]]));
    await ctx.reply(`📦 <b>KẾT QUẢ SẢN PHẨM</b>\nTìm thấy: ${result.total} sản phẩm · Trang ${result.page}/${Math.max(1, result.pages)}`, { parse_mode: "HTML" });
    for (const product of result.items) {
      const keyboard = [[Markup.button.callback("Xem chi tiết", `p:${product.id}`), Markup.button.callback("❤️", `fav:${product.id}`)]];
      const text = productText(product);
      const photo = product.product_images?.[0]?.image_url;
      if (photo) {
        try { await ctx.replyWithPhoto(photo, { caption: text, parse_mode: "HTML", ...Markup.inlineKeyboard(keyboard) }); continue; } catch { /* fall back to text when the image URL is unavailable */ }
      }
      await ctx.reply(text, { parse_mode: "HTML", ...Markup.inlineKeyboard(keyboard) });
    }
    const nav: any[] = [];
    if (state.categoryId) nav.push([Markup.button.callback("⚙️ Lọc thông số", "filter:open")]);
    const pageButtons = [];
    if (page > 1) pageButtons.push(Markup.button.callback("⬅️ Trước", `page:${page - 1}`));
    if (page < result.pages) pageButtons.push(Markup.button.callback("Tiếp ➡️", `page:${page + 1}`));
    if (pageButtons.length) nav.push(pageButtons);
    nav.push([Markup.button.callback("🏠 Trang chủ", "menu:home")]);
    await ctx.reply("Điều hướng kết quả:", Markup.inlineKeyboard(nav));
  }

  bot.action(/^cat:(\d+)$/, async ctx => {
    await ctx.answerCbQuery();
    const categoryId = BigInt(ctx.match[1]);
    const state: ClientState = { categoryId, page: 1, filters: [] };
    states.set(ctx.from.id, state);
    const category = (await listCategories()).find(item => item.id === categoryId);
    await ctx.reply(`📂 <b>${escapeHtml(category?.name ?? "Danh mục")}</b>\nBạn có thể xem sản phẩm hoặc lọc theo thông số kỹ thuật.`, {
      parse_mode: "HTML",
      ...Markup.inlineKeyboard([
        [Markup.button.callback("⚙️ Lọc thông số", "filter:open")],
        [Markup.button.callback("📦 Xem sản phẩm", "page:1")],
        [Markup.button.callback("⬅️ Danh mục khác", "menu:categories")]
      ])
    });
  });

  bot.action("filter:open", async ctx => {
    await ctx.answerCbQuery();
    const state = states.get(ctx.from.id);
    if (!state?.categoryId) return ctx.reply("Vui lòng chọn danh mục trước.");
    const filters = await getCategoryFilters(state.categoryId);
    if (!filters.length) return ctx.reply("Danh mục này chưa có thuộc tính lọc hoặc chưa có dữ liệu thông số.");
    const buttons = filters.map(item => [Markup.button.callback(`${item.name}`, `fa:${item.id}`)]);
    await ctx.reply("⚙️ <b>BỘ LỌC THÔNG SỐ</b>\nChọn thông số muốn lọc. Bạn có thể chọn nhiều điều kiện.", { parse_mode: "HTML", ...Markup.inlineKeyboard([...buttons, [Markup.button.callback("Xem kết quả", "page:1")], [Markup.button.callback("Xóa bộ lọc", "filter:clear")]]) });
  });
  bot.action(/^fa:(\d+)$/, async ctx => {
    await ctx.answerCbQuery();
    const state = states.get(ctx.from.id);
    if (!state?.categoryId) return;
    const definitions = await getCategoryFilters(state.categoryId);
    const attribute = definitions.find(item => item.id === BigInt(ctx.match[1]));
    if (!attribute) return ctx.reply("Thuộc tính lọc không còn khả dụng. Hãy mở lại bộ lọc.");
    state.filterOptions ??= new Map();
    state.filterOptions.set(ctx.match[1], attribute.options);
    states.set(ctx.from.id, state);
    const buttons = attribute.options.slice(0, 20).map((value, index) => [Markup.button.callback(value.slice(0, 48), `fv:${ctx.match[1]}:${index}`)]);
    await ctx.reply(`Chọn giá trị cho <b>${escapeHtml(attribute.name)}</b>:`, { parse_mode: "HTML", ...Markup.inlineKeyboard([...buttons, [Markup.button.callback("⬅️ Quay lại bộ lọc", "filter:open")]]) });
  });
  bot.action(/^fv:(\d+):(\d+)$/, async ctx => {
    await ctx.answerCbQuery();
    const state = states.get(ctx.from.id);
    const options = state?.filterOptions?.get(ctx.match[1]);
    const value = options?.[Number(ctx.match[2])];
    if (!state || !value) return ctx.reply("Giá trị lọc đã hết hiệu lực. Vui lòng mở lại bộ lọc.");
    const attributeId = BigInt(ctx.match[1]);
    state.filters = (state.filters ?? []).filter(item => item.attributeId !== attributeId);
    state.filters.push({ attributeId, value });
    state.page = 1;
    states.set(ctx.from.id, state);
    await ctx.reply(`Đã áp dụng: ${escapeHtml(value)}. Bạn có thể chọn thêm thuộc tính hoặc xem kết quả.`, { parse_mode: "HTML", ...Markup.inlineKeyboard([[Markup.button.callback("Chọn thêm bộ lọc", "filter:open"), Markup.button.callback("Xem kết quả", "page:1")], [Markup.button.callback("Xóa bộ lọc", "filter:clear")]]) });
  });
  bot.action("filter:clear", async ctx => {
    const state = states.get(ctx.from.id) ?? {};
    state.filters = [];
    state.page = 1;
    states.set(ctx.from.id, state);
    await ctx.answerCbQuery("Đã xóa bộ lọc");
    await showResults(ctx, ctx.from.id, 1);
  });
  bot.action(/^page:(\d+)$/, async ctx => {
    await ctx.answerCbQuery();
    await showResults(ctx, ctx.from.id, Number(ctx.match[1]));
  });
  bot.action(/^hist:(.+)$/, async ctx => {
    await ctx.answerCbQuery();
    const keyword = decodeURIComponent(ctx.match[1]);
    states.set(ctx.from.id, { keyword, page: 1, filters: [] });
    await showResults(ctx, ctx.from.id, 1);
  });

  bot.action(/^p:(\d+)$/, async ctx => {
    await ctx.answerCbQuery();
    const product = await getProduct(BigInt(ctx.match[1]), true);
    if (!product) return ctx.reply("Sản phẩm không còn được công khai.");
    const attributes = product.product_attribute_values.map((row: any) => `• ${escapeHtml(row.product_attributes.name)}: ${escapeHtml(row.value_text ?? row.value_number ?? row.value_boolean)}`).join("\n");
    const ids = product.product_identifiers.map((row: any) => `${row.identifier_type}: ${row.identifier_value}`).join("\n");
    const detail = `<b>${escapeHtml(product.name)}</b>\n\nDanh mục: ${escapeHtml(product.categories.name)}\nThương hiệu: ${escapeHtml(product.brands?.name)}\nModel: ${escapeHtml(product.model)}\n${escapeHtml(ids)}\n\n<b>Thông số kỹ thuật</b>\n${attributes || "Chưa cập nhật"}\n\nTồn kho: <b>${product.total_stock}</b>\nGiá: <b>${escapeHtml(priceLabel(product))}</b>\n\n${escapeHtml(product.short_description ?? "")}`;
    const keyboard = Markup.inlineKeyboard([
      [Markup.button.callback("🧾 Yêu cầu báo giá", `quote:${product.id}`), Markup.button.callback("❤️ Yêu thích", `fav:${product.id}`)],
      [Markup.button.callback("⬅️ Quay lại", "page:1"), Markup.button.callback("🏠 Trang chủ", "menu:home")]
    ]);
    const imageUrl = product.product_images[0]?.image_url ?? product.thumbnail_url;
    if (imageUrl) {
      try { await ctx.replyWithPhoto(imageUrl, { caption: detail.slice(0, 1024), parse_mode: "HTML", ...keyboard }); return; } catch { /* send text if photo cannot be loaded */ }
    }
    await ctx.reply(detail.slice(0, 3900), { parse_mode: "HTML", ...keyboard });
  });

  bot.action(/^fav:(\d+)$/, async ctx => {
    await ctx.answerCbQuery();
    const customer = await ensureCustomer(ctx.from.id, ctx.from);
    const productId = BigInt(ctx.match[1]);
    const existing = await prisma.customer_favorites.findUnique({ where: { customer_id_product_id: { customer_id: customer.id, product_id: productId } } });
    if (existing) {
      await prisma.customer_favorites.delete({ where: { id: existing.id } });
      await ctx.reply("Đã bỏ sản phẩm khỏi danh sách yêu thích.");
    } else {
      await prisma.customer_favorites.create({ data: { customer_id: customer.id, product_id: productId } });
      await ctx.reply("❤️ Đã lưu sản phẩm vào danh sách yêu thích.");
    }
  });

  bot.action(/^quote:(\d+)$/, async ctx => {
    await ctx.answerCbQuery();
    states.set(ctx.from.id, { mode: "quote", quoteProductId: BigInt(ctx.match[1]) });
    await ctx.reply("🧾 Vui lòng nhập số lượng và thông tin cần lưu ý. Ví dụ: 2 sản phẩm, cần giao tại Hà Nội.");
  });

  bot.command("search", async ctx => {
    const keyword = ctx.message.text.replace(/^\/search\s*/i, "").trim();
    if (!keyword) {
      states.set(ctx.from.id, { mode: "search", page: 1, filters: [] });
      return ctx.reply("Nhập tên sản phẩm, Model hoặc Part Number cần tìm.");
    }
    states.set(ctx.from.id, { keyword, page: 1, filters: [] });
    const customer = await ensureCustomer(ctx.from.id, ctx.from);
    const result = await listProducts({ q: keyword, status: "ACTIVE", page: 1, pageSize: 5 });
    await prisma.customer_search_history.create({ data: { customer_id: customer.id, keyword, result_count: result.total } });
    await showResults(ctx, ctx.from.id, 1);
  });
  bot.on("text", async ctx => {
    const state = states.get(ctx.from.id);
    if (!state?.mode || ctx.message.text.startsWith("/")) return;
    const text = ctx.message.text.trim();
    if (state.mode === "search") {
      if (!text) return ctx.reply("Vui lòng nhập từ khóa tìm kiếm.");
      state.mode = undefined;
      state.keyword = text;
      state.page = 1;
      state.filters = [];
      states.set(ctx.from.id, state);
      const customer = await ensureCustomer(ctx.from.id, ctx.from);
      const result = await listProducts({ q: text, status: "ACTIVE", page: 1, pageSize: 5 });
      await prisma.customer_search_history.create({ data: { customer_id: customer.id, keyword: text.slice(0, 300), result_count: result.total } });
      return showResults(ctx, ctx.from.id, 1);
    }
    if (state.mode === "quote" && state.quoteProductId) {
      const customer = await ensureCustomer(ctx.from.id, ctx.from);
      const product = await getProduct(state.quoteProductId, true);
      if (!product) { states.delete(ctx.from.id); return ctx.reply("Sản phẩm không còn khả dụng để báo giá."); }
      const quoteCode = `NLS-${Date.now().toString(36).toUpperCase()}`;
      const quantityMatch = text.match(/(?:^|\D)(\d{1,6})(?:\D|$)/);
      const quantity = Math.max(1, Math.min(100000, Number(quantityMatch?.[1] ?? 1)));
      const partNumber = product.product_identifiers.find((item: any) => item.identifier_type === "PART_NUMBER")?.identifier_value ?? null;
      await prisma.quote_requests.create({
        data: {
          quote_code: quoteCode, customer_id: customer.id, customer_name: customer.full_name,
          customer_phone: customer.phone, customer_email: customer.email, company_name: customer.company_name,
          message: text.slice(0, 4000),
          quote_request_items: { create: [{ product_id: product.id, product_name_snapshot: product.name, part_number_snapshot: partNumber, quantity, note: text.slice(0, 1000) }] }
        }
      });
      states.delete(ctx.from.id);
      return ctx.reply(`✅ Đã tiếp nhận yêu cầu báo giá.\nMã yêu cầu: <b>${quoteCode}</b>\nSản phẩm: ${escapeHtml(product.name)}\nSố lượng: ${quantity}\nNhân viên sẽ liên hệ bạn sau khi xử lý.`, { parse_mode: "HTML", ...mainMenu() });
    }
  });

  bot.catch((error, ctx) => {
    console.error("Client bot error:", error);
    void ctx.reply("Đã xảy ra lỗi khi xử lý yêu cầu. Vui lòng thử lại sau.").catch(replyError => console.error("Client bot error notification failed:", replyError));
  });
  return bot;
}
