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
  [Markup.button.callback("🧾 Báo giá", "menu:quote"), Markup.button.callback("❤️ Yêu thích", "menu:favorites")],
  [Markup.button.callback("🕘 Lịch sử", "menu:history"), Markup.button.callback("ℹ️ Hướng dẫn", "menu:help")]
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

function attributeNeedsReview(row: any): boolean {
  if (!row?.value_json) return false;
  try {
    const metadata = JSON.parse(row.value_json);
    return Array.isArray(metadata) && metadata.some(item => item?.verification_status === "NEEDS_REVIEW");
  } catch {
    return false;
  }
}

function productCard(product: any, index: number) {
  const family = String((product.product_attribute_values ?? []).find((row: any) => row.product_attributes?.name === "Họ sản phẩm")?.value_text ?? "");
  const category = `${product.categories?.name ?? ""} ${family}`.toLocaleLowerCase("vi");
  const priorities: Array<[RegExp, string[]]> = [
    [/lưu trữ|storage|ssd|hdd/, ["Dung lượng", "Giao tiếp / chuẩn", "Tốc độ / công suất", "Kích thước / form factor"]],
    [/bộ nhớ|ram|memory/, ["Dung lượng", "Chuẩn RAM", "Giao tiếp / chuẩn", "Tốc độ / công suất"]],
    [/vi xử lý|cpu|processor/, ["Giao tiếp / chuẩn", "Tốc độ / công suất", "Dung lượng"]],
    [/card mở rộng|gpu|đồ họa/, ["Dung lượng", "Giao tiếp / chuẩn", "Tốc độ / công suất"]],
    [/mạng|network/, ["Giao tiếp / chuẩn", "Tốc độ / công suất", "Kích thước / form factor"]],
    [/nguồn|ups|psu/, ["Tốc độ / công suất", "Giao tiếp / chuẩn", "Kích thước / form factor"]],
    [/máy chủ|server|máy tính/, ["Dung lượng", "Chuẩn RAM", "Giao tiếp / chuẩn", "Tốc độ / công suất", "Kích thước / form factor"]],
    [/phần mềm|bản quyền|software|license/, ["Dung lượng", "Giao tiếp / chuẩn", "Tốc độ / công suất"]],
    [/ngoại vi|máy in|scanner|màn hình|printer|monitor|peripheral/, ["Giao tiếp / chuẩn", "Tốc độ / công suất", "Kích thước / form factor"]]
  ];
  const values = new Map<string, string>();
  const reviewAttributes = new Set<string>();
  for (const row of product.product_attribute_values ?? []) {
    const name = row.product_attributes?.name;
    const value = row.value_text ?? row.value_number ?? row.value_boolean;
    if (name && value !== null && value !== undefined && String(value).trim()) {
      values.set(name, String(value));
      if (attributeNeedsReview(row)) reviewAttributes.add(name);
    }
  }
  const priority = priorities.find(([pattern]) => pattern.test(category))?.[1] ?? [];
  const semanticScore = (name: string) => {
    const value = name.toLocaleLowerCase("vi");
    if (/dung lượng|capacity|size/.test(value)) return 100;
    if (/giao tiếp|interface|kết nối|connector|bus/.test(value)) return 90;
    if (/chuẩn|type|loại|phiên bản|version/.test(value)) return 80;
    if (/tốc độ|speed|frequency|bus|băng thông/.test(value)) return 70;
    if (/công suất|power|watt/.test(value)) return 65;
    if (/model|dòng sản phẩm|series/.test(value)) return 60;
    if (/form factor|kích thước|định dạng/.test(value)) return 50;
    return 0;
  };
  const hidden = new Set(["Tình trạng", "Cam kết", "Loại sản phẩm", "Mô tả gốc", "Ghi chú", "Từ khóa tìm kiếm", "Trạng thái chuẩn hóa", "Cần rà soát", "Độ tin cậy nguồn", "Ghi chú rà soát nội bộ", "Họ sản phẩm", "Mã định danh ứng viên", "Cờ rà soát nguồn", "Ghi chú quyết định nguồn", "Diễn giải tên hiển thị", "Nguồn nhận diện thương hiệu"]);
  const semanticNames = [...values.keys()].sort((a, b) => semanticScore(b) - semanticScore(a));
  const orderedNames = [...new Set([...priority, ...semanticNames])];
  const specs = orderedNames.filter(name => values.has(name) && !hidden.has(name)).slice(0, 4)
    .map(name => `${name}: ${values.get(name)}${reviewAttributes.has(name) ? " ⚠️" : ""}`);
  const partNumber = (product.product_identifiers ?? [])
    .find((item: any) => item.identifier_type === "PART_NUMBER")?.identifier_value;
  const lines = [
    `<b>${index + 1}. ${escapeHtml(String(product.name).slice(0, 175))}</b>`,
    `<i>${escapeHtml(product.brands?.name || "Đang cập nhật thương hiệu")} · ${escapeHtml(product.categories?.name || "Sản phẩm khác")}</i>`,
    ...(partNumber ? [`Mã P/N: <code>${escapeHtml(partNumber)}</code>`] : []),
    ...(specs.length ? [`⚙️ ${escapeHtml(specs.join(" · "))}`] : []),
    `📦 Tồn kho: <b>${stockOf(product)}</b> · Giá: <b>${escapeHtml(priceLabel(product))}</b>`
  ];
  return lines.join("\n");
}

function resultKeyboard(items: any[], page: number, pages: number, hasFilters: boolean) {
  const rows: any[] = [];
  for (const product of items) {
    rows.push([
      Markup.button.callback(`🔍 ${String(product.name).slice(0, 24)}`, `p:${product.id}`),
      Markup.button.callback("♡", `fav:${product.id}`)
    ]);
  }
  if (hasFilters) rows.push([Markup.button.callback("⚙️ Bộ lọc", "filter:open"), Markup.button.callback("♻️ Xóa lọc", "filter:clear")]);
  const paging = [];
  if (page > 1) paging.push(Markup.button.callback("‹ Trước", `page:${page - 1}`));
  paging.push(Markup.button.callback(`${page}/${Math.max(1, pages)}`, "noop"));
  if (page < pages) paging.push(Markup.button.callback("Tiếp ›", `page:${page + 1}`));
  rows.push(paging);
  rows.push([Markup.button.callback("📂 Danh mục", "menu:categories"), Markup.button.callback("⌂ Trang chủ", "menu:home")]);
  return Markup.inlineKeyboard(rows);
}

async function sendOrEdit(ctx: any, message: string, extra: any) {
  if (ctx.callbackQuery) {
    try {
      await ctx.editMessageText(message, { parse_mode: "HTML", ...extra });
      return;
    } catch (error: any) {
      const description = String(error?.description ?? error?.message ?? "");
      if (!description.includes("message is not modified")) {
        // The source message may be a photo or may no longer be editable as text.
      } else return;
    }
  }
  await ctx.reply(message, { parse_mode: "HTML", ...extra });
}

export function createClientBot() {
  if (!env.clientBotToken) return null;
  const bot = new Telegraf(env.clientBotToken);

  async function showHome(ctx: any, userId: number, firstName?: string) {
    states.delete(userId);
    const greeting = firstName ? `Xin chào ${escapeHtml(firstName)}! 👋\n\n` : "";
    const message = `<b>NHATLINH AI SUPPORT</b>\n${greeting}Tra cứu máy chủ, linh kiện, thiết bị mạng và sản phẩm công nghệ.\n\n<b>Bạn muốn tìm gì hôm nay?</b>\nChọn một chức năng bên dưới hoặc nhập trực tiếp tên sản phẩm, Model hay Part Number để tìm kiếm.`;
    await sendOrEdit(ctx, message, mainMenu());
  }

  async function showCategories(ctx: any) {
    const categories = await listCategories();
    const roots = categories.filter(category => !category.parent_id && category.other_categories?.length);
    const buttons = roots.slice(0, 40).map(category => {
      const count = category.other_categories.reduce((sum: number, child: any) => sum + child._count.products, 0);
      return [Markup.button.callback(`${category.name} · ${count}`, `catgroup:${category.id}`)];
    });
    // Compatibility: also show any legacy top-level category that has products directly.
    categories.filter(category => !category.parent_id && !category.other_categories?.length && category._count.products > 0)
      .slice(0, Math.max(0, 40 - buttons.length))
      .forEach(category => buttons.push([Markup.button.callback(`${category.name} · ${category._count.products}`, `cat:${category.id}`)]));
    buttons.push([Markup.button.callback("⌂ Trang chủ", "menu:home")]);
    await sendOrEdit(ctx, "<b>📂 DANH MỤC SẢN PHẨM</b>\nChọn nhóm hàng, sau đó chọn loại sản phẩm cụ thể.", Markup.inlineKeyboard(buttons));
  }

  async function showResults(ctx: any, userId: number, page = 1) {
    const state = states.get(userId) ?? {};
    const result = await listProducts({
      q: state.keyword, categoryId: state.categoryId, attributeFilters: state.filters,
      status: "ACTIVE", page, pageSize: 5
    });
    state.page = result.page;
    states.set(userId, state);

    const heading = state.keyword
      ? `🔎 Từ khóa: <b>${escapeHtml(state.keyword)}</b>`
      : state.categoryId
        ? `📂 Danh mục: <b>${escapeHtml((await listCategories()).find(c => c.id === state.categoryId)?.name ?? "Sản phẩm")}</b>`
        : "<b>📦 SẢN PHẨM</b>";
    const filterLine = state.filters?.length
      ? `\n⚙️ Bộ lọc: ${state.filters.map(f => escapeHtml(f.value)).join(" · ")}`
      : "";
    if (!result.items.length) {
      const keyboard = Markup.inlineKeyboard([
        [Markup.button.callback("♻️ Xóa bộ lọc", "filter:clear"), Markup.button.callback("📂 Danh mục", "menu:categories")],
        [Markup.button.callback("⌂ Trang chủ", "menu:home")]
      ]);
      return sendOrEdit(ctx, `${heading}\n\nKhông tìm thấy sản phẩm phù hợp.${filterLine}\nThử từ khóa khác hoặc bỏ bớt điều kiện lọc.`, keyboard);
    }

    const cards = result.items.map((product, index) => productCard(product, index)).join("\n\n────────────\n\n");
    const message = `${heading}\nTìm thấy <b>${result.total}</b> sản phẩm · Trang <b>${result.page}/${Math.max(1, result.pages)}</b>${filterLine}\n\n${cards}\n\n<i>Chọn tên sản phẩm bên dưới để xem thông tin chi tiết.</i>`;
    return sendOrEdit(ctx, message, resultKeyboard(result.items, result.page, result.pages, Boolean(state.categoryId)));
  }

  bot.start(async ctx => {
    await ensureCustomer(ctx.from.id, ctx.from);
    await showHome(ctx, ctx.from.id, ctx.from.first_name);
  });

  bot.command("help", async ctx => {
    await sendOrEdit(ctx, "🔎 Tìm theo tên, Model hoặc Part Number. Có thể nhập nhiều từ, ví dụ: <code>SSD 480GB</code>.\n📂 Chọn danh mục để lọc theo thông số.\n📦 Tồn kho hiển thị đúng số lượng, kể cả 0.\n💬 Giá chỉ hiển thị khi được công khai.\n🧾 Gửi yêu cầu báo giá từ trang chi tiết sản phẩm.", mainMenu());
  });
  bot.command("categories", showCategories);
  bot.command("search", async ctx => {
    const keyword = ctx.message.text.replace(/^\/search\s*/i, "").trim();
    if (!keyword) {
      states.set(ctx.from.id, { mode: "search", page: 1, filters: [] });
      return ctx.reply("Nhập tên sản phẩm, Model hoặc Part Number cần tìm.");
    }
    await runSearch(ctx, ctx.from.id, keyword);
  });

  async function runSearch(ctx: any, userId: number, keyword: string) {
    const cleanKeyword = keyword.trim().slice(0, 250);
    if (!cleanKeyword) return ctx.reply("Vui lòng nhập từ khóa tìm kiếm.");
    states.set(userId, { keyword: cleanKeyword, page: 1, filters: [] });
    const customer = await ensureCustomer(userId, ctx.from);
    const result = await listProducts({ q: cleanKeyword, status: "ACTIVE", page: 1, pageSize: 5 });
    await prisma.customer_search_history.create({
      data: { customer_id: customer.id, keyword: cleanKeyword, result_count: result.total }
    });
    return showResults(ctx, userId, 1);
  }

  bot.action("menu:home", async ctx => {
    await ctx.answerCbQuery();
    await showHome(ctx, ctx.from.id);
  });
  bot.action("menu:search", async ctx => {
    await ctx.answerCbQuery();
    states.set(ctx.from.id, { mode: "search", page: 1, filters: [] });
    await sendOrEdit(ctx, "<b>🔎 TÌM KIẾM SẢN PHẨM</b>\nNhập tên sản phẩm, Model hoặc Part Number.\nVí dụ: <code>SSD 480GB</code>, <code>400-ATIN</code>, <code>Samsung PM1653</code>.", mainMenu());
  });
  bot.action("menu:categories", async ctx => {
    await ctx.answerCbQuery();
    await showCategories(ctx);
  });
  bot.action("menu:quote", async ctx => {
    await ctx.answerCbQuery();
    await sendOrEdit(ctx, "🧾 Để gửi yêu cầu báo giá, hãy tìm và mở sản phẩm, sau đó chọn <b>Yêu cầu báo giá</b>.", mainMenu());
  });
  bot.action("menu:help", async ctx => {
    await ctx.answerCbQuery();
    await sendOrEdit(ctx, "🔎 Tìm theo tên, Model hoặc Part Number; có thể nhập nhiều từ.\n📂 Chọn danh mục để lọc theo thông số.\n📦 Tồn kho hiển thị đúng số lượng, kể cả 0.\n💬 Giá chỉ hiển thị khi được công khai.\n🧾 Gửi yêu cầu báo giá từ trang chi tiết sản phẩm.", mainMenu());
  });
  bot.action("noop", async ctx => ctx.answerCbQuery());

  bot.action("menu:favorites", async ctx => {
    await ctx.answerCbQuery();
    const customer = await ensureCustomer(ctx.from.id, ctx.from);
    const rows = await prisma.customer_favorites.findMany({
      where: { customer_id: customer.id, products: { status: "ACTIVE", deleted_at: null } },
      include: { products: { include: { categories: true, brands: true, product_prices: true, product_inventory: true, product_identifiers: true } } },
      orderBy: { created_at: "desc" }, take: 8
    });
    if (!rows.length) return sendOrEdit(ctx, "❤️ <b>YÊU THÍCH</b>\nBạn chưa lưu sản phẩm nào.", mainMenu());
    const lines = rows.map((row, i) => {
      const product = row.products;
      return `<b>${i + 1}. ${escapeHtml(String(product.name).slice(0, 130))}</b>\n<i>${escapeHtml(product.brands?.name || "Đang cập nhật")} · ${escapeHtml(product.categories?.name || "Sản phẩm khác")}</i>\nTồn kho: <b>${stockOf(product)}</b> · Giá: <b>${escapeHtml(priceLabel(product))}</b>`;
    });
    const keyboard = Markup.inlineKeyboard([
      ...rows.map(row => [Markup.button.callback(`Xem: ${String(row.products.name).slice(0, 22)}`, `p:${row.product_id}`), Markup.button.callback("Bỏ ♡", `fav:${row.product_id}`)]),
      [Markup.button.callback("⌂ Trang chủ", "menu:home")]
    ]);
    return sendOrEdit(ctx, `❤️ <b>SẢN PHẨM YÊU THÍCH</b>\n\n${lines.join("\n\n")}`, keyboard);
  });

  bot.action("menu:history", async ctx => {
    await ctx.answerCbQuery();
    const customer = await ensureCustomer(ctx.from.id, ctx.from);
    const rows = await prisma.customer_search_history.findMany({ where: { customer_id: customer.id }, orderBy: { created_at: "desc" }, take: 8 });
    if (!rows.length) return sendOrEdit(ctx, "🕘 <b>LỊCH SỬ TÌM KIẾM</b>\nBạn chưa có lịch sử tìm kiếm.", mainMenu());
    const buttons = rows.map(row => [Markup.button.callback(`🔎 ${row.keyword.slice(0, 35)} · ${row.result_count}`, `hist:${row.id}`)]);
    buttons.push([Markup.button.callback("⌂ Trang chủ", "menu:home")]);
    return sendOrEdit(ctx, "🕘 <b>LỊCH SỬ TÌM KIẾM</b>\nChọn một từ khóa để tìm lại:", Markup.inlineKeyboard(buttons));
  });

  bot.action(/^catgroup:(\d+)$/, async ctx => {
    await ctx.answerCbQuery();
    const categories = await listCategories();
    const parent = categories.find(category => category.id === BigInt(ctx.match[1]));
    if (!parent) return sendOrEdit(ctx, "Không tìm thấy nhóm danh mục.", mainMenu());
    const children = (parent.other_categories ?? []).filter((child: any) => child._count.products > 0);
    const buttons = children.map((child: any) => [
      Markup.button.callback(`${child.name} · ${child._count.products}`, `cat:${child.id}`)
    ]);
    buttons.push([Markup.button.callback("⬅️ Danh mục chính", "menu:categories")]);
    buttons.push([Markup.button.callback("⌂ Trang chủ", "menu:home")]);
    return sendOrEdit(ctx, `<b>📂 ${escapeHtml(parent.name)}</b>\nChọn loại sản phẩm:`, Markup.inlineKeyboard(buttons));
  });

  bot.action(/^cat:(\d+)$/, async ctx => {
    await ctx.answerCbQuery();
    states.set(ctx.from.id, { categoryId: BigInt(ctx.match[1]), page: 1, filters: [] });
    return showResults(ctx, ctx.from.id, 1);
  });

  bot.action("filter:open", async ctx => {
    await ctx.answerCbQuery();
    const state = states.get(ctx.from.id);
    if (!state?.categoryId) return sendOrEdit(ctx, "Hãy chọn danh mục trước khi lọc thông số.", mainMenu());
    const filters = await getCategoryFilters(state.categoryId);
    if (!filters.length) return sendOrEdit(ctx, "Danh mục này chưa có thuộc tính lọc hoặc chưa có dữ liệu thông số.", Markup.inlineKeyboard([[Markup.button.callback("⬅️ Quay lại kết quả", "page:1")]]));
    const buttons = filters.map(item => [Markup.button.callback(`${item.name}${item.unit ? ` (${item.unit})` : ""}`, `fa:${item.id}`)]);
    buttons.push([Markup.button.callback("📦 Xem kết quả", "page:1")]);
    buttons.push([Markup.button.callback("⬅️ Quay lại", "page:1")]);
    return sendOrEdit(ctx, "⚙️ <b>BỘ LỌC THÔNG SỐ</b>\nChọn thuộc tính muốn lọc. Có thể kết hợp nhiều điều kiện.", Markup.inlineKeyboard(buttons));
  });

  bot.action(/^fa:(\d+)$/, async ctx => {
    await ctx.answerCbQuery();
    const state = states.get(ctx.from.id);
    if (!state?.categoryId) return;
    const definitions = await getCategoryFilters(state.categoryId);
    const attribute = definitions.find(item => item.id === BigInt(ctx.match[1]));
    if (!attribute) return sendOrEdit(ctx, "Thuộc tính lọc không còn khả dụng. Hãy mở lại bộ lọc.", Markup.inlineKeyboard([[Markup.button.callback("⬅️ Quay lại", "filter:open")]]));
    state.filterOptions ??= new Map();
    state.filterOptions.set(ctx.match[1], attribute.options);
    states.set(ctx.from.id, state);
    const buttons = attribute.options.slice(0, 20).map((value, index) => [Markup.button.callback(value.slice(0, 48), `fv:${ctx.match[1]}:${index}`)]);
    buttons.push([Markup.button.callback("⬅️ Quay lại bộ lọc", "filter:open")]);
    return sendOrEdit(ctx, `Chọn giá trị cho <b>${escapeHtml(attribute.name)}</b>:`, Markup.inlineKeyboard(buttons));
  });

  bot.action(/^fv:(\d+):(\d+)$/, async ctx => {
    await ctx.answerCbQuery();
    const state = states.get(ctx.from.id);
    const options = state?.filterOptions?.get(ctx.match[1]);
    const value = options?.[Number(ctx.match[2])];
    if (!state || !value) return sendOrEdit(ctx, "Giá trị lọc đã hết hiệu lực. Vui lòng mở lại bộ lọc.", mainMenu());
    const attributeId = BigInt(ctx.match[1]);
    state.filters = (state.filters ?? []).filter(item => item.attributeId !== attributeId);
    state.filters.push({ attributeId, value });
    state.page = 1;
    states.set(ctx.from.id, state);
    const active = state.filters.map(item => escapeHtml(item.value)).join(" · ");
    return sendOrEdit(ctx, `Đã áp dụng bộ lọc: <b>${active}</b>\nBạn có thể chọn thêm thuộc tính hoặc xem kết quả.`, Markup.inlineKeyboard([
      [Markup.button.callback("➕ Chọn thêm", "filter:open"), Markup.button.callback("📦 Xem kết quả", "page:1")],
      [Markup.button.callback("♻️ Xóa bộ lọc", "filter:clear")]
    ]));
  });

  bot.action("filter:clear", async ctx => {
    const state = states.get(ctx.from.id) ?? {};
    state.filters = [];
    state.page = 1;
    states.set(ctx.from.id, state);
    await ctx.answerCbQuery("Đã xóa bộ lọc");
    return showResults(ctx, ctx.from.id, 1);
  });
  bot.action(/^page:(\d+)$/, async ctx => {
    await ctx.answerCbQuery();
    return showResults(ctx, ctx.from.id, Number(ctx.match[1]));
  });
  bot.action(/^hist:(\d+)$/, async ctx => {
    await ctx.answerCbQuery();
    const customer = await ensureCustomer(ctx.from.id, ctx.from);
    const row = await prisma.customer_search_history.findFirst({ where: { id: BigInt(ctx.match[1]), customer_id: customer.id } });
    if (!row) return sendOrEdit(ctx, "Không tìm thấy lịch sử tìm kiếm này.", mainMenu());
    return runSearch(ctx, ctx.from.id, row.keyword);
  });

  bot.action(/^p:(\d+)$/, async ctx => {
    await ctx.answerCbQuery();
    const product = await getProduct(BigInt(ctx.match[1]), true);
    if (!product) return sendOrEdit(ctx, "Sản phẩm không còn được công khai.", mainMenu());
    const attributeMap = new Map<string, string>();
    const reviewAttributes = new Set<string>();
    for (const row of product.product_attribute_values) {
      const key = row.product_attributes.name;
      const value = row.value_text ?? row.value_number ?? row.value_boolean;
      if (value !== null && value !== undefined) {
        attributeMap.set(key, String(value));
        if (attributeNeedsReview(row)) reviewAttributes.add(key);
      }
    }
    const partNumber = product.product_identifiers.find((row: any) => row.identifier_type === "PART_NUMBER")?.identifier_value;
    const sku = product.product_identifiers.find((row: any) => row.identifier_type === "SKU")?.identifier_value;
    const unclassifiedCodes = product.product_identifiers
      .filter((row: any) => row.identifier_type === "OTHER")
      .map((row: any) => row.identifier_value).slice(0, 8);
    const hiddenAttributes = new Set(["Tình trạng", "Cam kết", "Loại sản phẩm", "Từ khóa tìm kiếm", "Trạng thái chuẩn hóa", "Cần rà soát", "Độ tin cậy nguồn", "Ghi chú rà soát nội bộ", "Họ sản phẩm", "Mã định danh ứng viên", "Cờ rà soát nguồn", "Ghi chú quyết định nguồn", "Diễn giải tên hiển thị"]);
    const attributes = [...attributeMap.entries()]
      .filter(([name]) => !hiddenAttributes.has(name))
      .map(([name, value]) => `• ${reviewAttributes.has(name) ? "⚠️ " : ""}${escapeHtml(name)}: ${escapeHtml(value)}${reviewAttributes.has(name) ? " (cần xác minh)" : ""}`)
      .join("\n");
    const detail = `<b>${escapeHtml(product.name)}</b>\n\n<b>THÔNG TIN SẢN PHẨM</b>\nDanh mục: ${escapeHtml(product.categories?.name || "Sản phẩm khác")}\nThương hiệu: ${escapeHtml(product.brands?.name || "Đang cập nhật")}\nModel: ${escapeHtml(product.model || "Chưa cập nhật")}\nP/N: <code>${escapeHtml(partNumber || "Chưa xác minh")}</code>\n${unclassifiedCodes.length ? `Mã tham khảo (chưa phân loại): <code>${escapeHtml(unclassifiedCodes.join(", "))}</code>\n` : ""}Mã nội bộ: <code>${escapeHtml(sku || "Chưa cập nhật")}</code>\nCam kết: ${escapeHtml(attributeMap.get("Cam kết") || "Chưa tách riêng; xem mô tả gốc")}\nTình trạng: <b>${escapeHtml(attributeMap.get("Tình trạng") || "Mới 100%")}</b>\n\n<b>THÔNG SỐ KỸ THUẬT</b>\n${reviewAttributes.size ? "⚠️ Một số thông số được trích xuất từ mô tả nguồn và cần xác minh.\n" : ""}${attributes || "Chưa cập nhật"}\n\nTồn kho: <b>${product.total_stock}</b>\nGiá: <b>${escapeHtml(priceLabel(product))}</b>\n\n<b>MÔ TẢ GỐC</b>\n${escapeHtml(String(product.description || "Chưa có mô tả").slice(0, 700))}`;
    const keyboard = Markup.inlineKeyboard([
      [Markup.button.callback("🧾 Yêu cầu báo giá", `quote:${product.id}`), Markup.button.callback("❤️ Yêu thích", `fav:${product.id}`)],
      [Markup.button.callback("⬅️ Quay lại kết quả", "page:1"), Markup.button.callback("⌂ Trang chủ", "menu:home")]
    ]);
    return sendOrEdit(ctx, detail.slice(0, 3900), keyboard);
  });

  bot.action(/^fav:(\d+)$/, async ctx => {
    const customer = await ensureCustomer(ctx.from.id, ctx.from);
    const productId = BigInt(ctx.match[1]);
    const existing = await prisma.customer_favorites.findUnique({
      where: { customer_id_product_id: { customer_id: customer.id, product_id: productId } }
    });
    if (existing) {
      await prisma.customer_favorites.delete({ where: { id: existing.id } });
      await ctx.answerCbQuery("Đã bỏ khỏi yêu thích");
    } else {
      await prisma.customer_favorites.create({ data: { customer_id: customer.id, product_id: productId } });
      await ctx.answerCbQuery("Đã lưu yêu thích");
    }
  });

  bot.action(/^quote:(\d+)$/, async ctx => {
    await ctx.answerCbQuery();
    states.set(ctx.from.id, { mode: "quote", quoteProductId: BigInt(ctx.match[1]) });
    await sendOrEdit(ctx, "🧾 <b>YÊU CẦU BÁO GIÁ</b>\nNhập số lượng và thông tin cần lưu ý. Ví dụ: <code>2 sản phẩm, cần giao tại Hà Nội</code>.", Markup.inlineKeyboard([[Markup.button.callback("Hủy", "menu:home")]]));
  });

  bot.on("text", async ctx => {
    const incoming = ctx.message.text.trim();
    if (!incoming || incoming.startsWith("/")) return;
    const state = states.get(ctx.from.id);
    if (state?.mode === "quote" && state.quoteProductId) {
      const customer = await ensureCustomer(ctx.from.id, ctx.from);
      const product = await getProduct(state.quoteProductId, true);
      if (!product) {
        states.delete(ctx.from.id);
        return ctx.reply("Sản phẩm không còn khả dụng để báo giá.");
      }
      const quoteCode = `NLS-${Date.now().toString(36).toUpperCase()}`;
      const quantityMatch = incoming.match(/(?:^|\D)(\d{1,6})(?:\D|$)/);
      const quantity = Math.max(1, Math.min(100000, Number(quantityMatch?.[1] ?? 1)));
      const partNumber = product.product_identifiers.find((item: any) => item.identifier_type === "PART_NUMBER")?.identifier_value ?? null;
      await prisma.quote_requests.create({
        data: {
          quote_code: quoteCode, customer_id: customer.id, customer_name: customer.full_name,
          customer_phone: customer.phone, customer_email: customer.email, company_name: customer.company_name,
          message: incoming.slice(0, 4000),
          quote_request_items: { create: [{ product_id: product.id, product_name_snapshot: product.name, part_number_snapshot: partNumber, quantity, note: incoming.slice(0, 1000) }] }
        }
      });
      states.delete(ctx.from.id);
      return ctx.reply(`✅ Đã tiếp nhận yêu cầu báo giá.\nMã yêu cầu: <b>${quoteCode}</b>\nSản phẩm: ${escapeHtml(product.name)}\nSố lượng: ${quantity}\nNhân viên sẽ liên hệ bạn sau khi xử lý.`, { parse_mode: "HTML", ...mainMenu() });
    }
    // Natural text input always searches unless the user is in the quote flow.
    return runSearch(ctx, ctx.from.id, incoming);
  });

  bot.catch((error, ctx) => {
    console.error("Client bot error:", error);
    void ctx.reply("Đã xảy ra lỗi khi xử lý yêu cầu. Vui lòng thử lại sau.").catch(replyError => console.error("Client bot error notification failed:", replyError));
  });
  return bot;
}
