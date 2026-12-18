import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { prisma } from "../config/database";
import { env } from "../config/env";
import { adjustStock, createBrand, createCategory, createProduct, getProduct, listBrands, listCategories, listProducts, setProductPrice, updateProductStatus } from "../services/catalog";
import { canManageCatalog, canManagePrice, canManageStock, findActiveAdmin } from "../services/access";

const idSchema = z.coerce.bigint().positive();
const productStatus = z.enum(["DRAFT", "ACTIVE", "INACTIVE", "OUT_OF_STOCK", "DISCONTINUED"]);
const visibility = z.enum(["HIDDEN", "PUBLIC", "ON_REQUEST"]);
const movement = z.enum(["IMPORT", "EXPORT", "ADJUSTMENT", "RETURN", "DAMAGE"]);

async function adminContext(request: any) {
  if (!env.adminApiKey || request.headers["x-admin-api-key"] !== env.adminApiKey) return null;
  const headerId = request.headers["x-telegram-user-id"];
  if (!headerId) return null;
  return findActiveAdmin(String(headerId));
}

// Public DTO: never serialize raw Prisma objects or internal prices/identifiers.
function attributeNeedsReview(valueJson: unknown): boolean {
  if (typeof valueJson !== "string" || !valueJson) return false;
  try {
    const metadata = JSON.parse(valueJson);
    return Array.isArray(metadata) && metadata.some((item: any) => item?.verification_status === "NEEDS_REVIEW");
  } catch {
    return false;
  }
}

function toPublicProduct(product: any) {
  const price = product.product_prices;
  const publicPrice = price?.price_visibility === "PUBLIC" && price.price !== null;
  const privateAttributeNames = new Set(["Từ khóa tìm kiếm", "Trạng thái chuẩn hóa", "Cần rà soát", "Độ tin cậy nguồn", "Ghi chú rà soát nội bộ", "Họ sản phẩm", "Mã định danh ứng viên", "Cờ rà soát nguồn", "Ghi chú quyết định nguồn", "Diễn giải tên hiển thị", "Nguồn nhận diện thương hiệu"]);
  const attributes = (product.product_attribute_values ?? []).map((row: any) => ({
    name: row.product_attributes?.name,
    value: row.value_text ?? row.value_number ?? row.value_boolean,
    needs_review: attributeNeedsReview(row.value_json)
  })).filter((row: any) => row.name && !privateAttributeNames.has(row.name)
    && row.value !== null && row.value !== undefined && String(row.value).trim());
  const identifiers = (product.product_identifiers ?? [])
    .filter((row: any) => ["PART_NUMBER", "MPN", "EAN", "UPC"].includes(row.identifier_type))
    .map((row: any) => ({ type: row.identifier_type, value: row.identifier_value }));
  return {
    id: String(product.id),
    name: product.name,
    model: product.model,
    description: product.short_description,
    category: product.categories?.name ?? "Sản phẩm khác",
    brand: product.brands?.name ?? null,
    identifiers,
    attributes,
    stock: (product.product_inventory ?? []).reduce((sum: number, row: any) => sum + row.quantity, 0),
    price: publicPrice
      ? { visibility: "PUBLIC", amount: Number(price.price), currency: price.currency }
      : { visibility: price?.price_visibility === "ON_REQUEST" ? "ON_REQUEST" : "HIDDEN" }
  };
}

export async function catalogRoutes(app: FastifyInstance) {
  app.get("/categories", async () => ({ success: true, data: await listCategories() }));
  app.get("/brands", async () => ({ success: true, data: await listBrands() }));

  // Public search endpoints expose ACTIVE products only and use a strict DTO.
  app.get("/products", async request => {
    const query = z.object({
      q: z.string().max(250).optional(),
      categoryId: z.coerce.bigint().positive().optional(),
      brandId: z.coerce.bigint().positive().optional(),
      page: z.coerce.number().int().positive().default(1),
      pageSize: z.coerce.number().int().positive().max(50).default(20)
    }).parse(request.query);
    const result = await listProducts({ ...query, status: "ACTIVE" });
    return {
      success: true,
      data: result.items.map(toPublicProduct),
      pagination: { total: result.total, page: result.page, pageSize: result.pageSize, pages: result.pages }
    };
  });

  app.get("/products/:id", async (request, reply) => {
    const { id } = z.object({ id: idSchema }).parse(request.params);
    const product = await getProduct(id, true);
    if (!product) return reply.code(404).send({ success: false, message: "Không tìm thấy sản phẩm" });
    return { success: true, data: toPublicProduct(product) };
  });

  // Backward-compatible alias for clients already using /public/products.
  app.get("/public/products", async request => {
    const query = z.object({
      q: z.string().max(250).optional(),
      categoryId: z.coerce.bigint().positive().optional(),
      page: z.coerce.number().int().positive().default(1)
    }).parse(request.query);
    const result = await listProducts({ ...query, status: "ACTIVE", pageSize: 20 });
    return {
      success: true,
      data: result.items.map(toPublicProduct),
      pagination: { total: result.total, page: result.page, pages: result.pages }
    };
  });

  app.get("/admin/products", async (request, reply) => {
    const admin = await adminContext(request);
    if (!admin || !canManageCatalog(admin.admin_roles.code)) return reply.code(403).send({ success: false, message: "Không có quyền" });
    const query = z.object({
      q: z.string().max(250).optional(),
      categoryId: z.coerce.bigint().positive().optional(),
      brandId: z.coerce.bigint().positive().optional(),
      status: productStatus.optional(),
      page: z.coerce.number().int().positive().default(1),
      pageSize: z.coerce.number().int().positive().max(100).default(30)
    }).parse(request.query);
    const result = await listProducts(query);
    return {
      success: true,
      data: result.items,
      pagination: { total: result.total, page: result.page, pageSize: result.pageSize, pages: result.pages }
    };
  });

  app.get("/admin/products/:id", async (request, reply) => {
    const admin = await adminContext(request);
    if (!admin || !canManageCatalog(admin.admin_roles.code)) return reply.code(403).send({ success: false, message: "Không có quyền" });
    const { id } = z.object({ id: idSchema }).parse(request.params);
    const product = await getProduct(id);
    if (!product) return reply.code(404).send({ success: false, message: "Không tìm thấy sản phẩm" });
    return { success: true, data: product };
  });

  app.post("/admin/categories", async (request, reply) => {
    const admin = await adminContext(request);
    if (!admin || !canManageCatalog(admin.admin_roles.code)) return reply.code(403).send({ success: false, message: "Không có quyền" });
    const body = z.object({ name: z.string().min(2).max(150), parentId: idSchema.optional(), description: z.string().optional() }).parse(request.body);
    return { success: true, data: await createCategory({ ...body, adminId: admin.id }) };
  });

  app.post("/admin/brands", async (request, reply) => {
    const admin = await adminContext(request);
    if (!admin || !canManageCatalog(admin.admin_roles.code)) return reply.code(403).send({ success: false, message: "Không có quyền" });
    const body = z.object({ name: z.string().min(1).max(150) }).parse(request.body);
    return { success: true, data: await createBrand(body.name, admin.id) };
  });

  app.post("/admin/products", async (request, reply) => {
    const admin = await adminContext(request);
    if (!admin || !canManageCatalog(admin.admin_roles.code)) return reply.code(403).send({ success: false, message: "Không có quyền" });
    const body = z.object({
      name: z.string().min(2).max(300), categoryId: idSchema, brandId: idSchema.optional(),
      model: z.string().max(200).optional(), description: z.string().optional(),
      partNumber: z.string().max(200).optional(), sku: z.string().max(200).optional(),
      status: z.enum(["DRAFT", "ACTIVE"]).default("DRAFT")
    }).parse(request.body);
    return { success: true, data: await createProduct({ ...body, adminId: admin.id }) };
  });

  app.patch("/admin/products/:id/status", async (request, reply) => {
    const admin = await adminContext(request);
    if (!admin || !canManageCatalog(admin.admin_roles.code)) return reply.code(403).send({ success: false, message: "Không có quyền" });
    const { id } = z.object({ id: idSchema }).parse(request.params);
    const { status } = z.object({ status: productStatus }).parse(request.body);
    return { success: true, data: await updateProductStatus(id, status, admin.id) };
  });

  app.put("/admin/products/:id/price", async (request, reply) => {
    const admin = await adminContext(request);
    if (!admin || !canManagePrice(admin.admin_roles.code)) return reply.code(403).send({ success: false, message: "Không có quyền" });
    const { id } = z.object({ id: idSchema }).parse(request.params);
    const body = z.object({ visibility, price: z.number().nonnegative().optional() }).parse(request.body);
    if (body.visibility === "PUBLIC" && body.price === undefined) return reply.code(400).send({ success: false, message: "Giá công khai cần có price" });
    return { success: true, data: await setProductPrice({ productId: id, ...body, adminId: admin.id }) };
  });

  app.post("/admin/products/:id/stock", async (request, reply) => {
    const admin = await adminContext(request);
    if (!admin || !canManageStock(admin.admin_roles.code)) return reply.code(403).send({ success: false, message: "Không có quyền" });
    const { id } = z.object({ id: idSchema }).parse(request.params);
    const body = z.object({ type: movement, quantity: z.number().int().nonnegative(), note: z.string().max(2000).optional() }).parse(request.body);
    return { success: true, data: await adjustStock({ productId: id, ...body, adminId: admin.id }) };
  });

  app.get("/admin/dashboard", async (request, reply) => {
    const admin = await adminContext(request);
    if (!admin) return reply.code(403).send({ success: false, message: "Không có quyền" });
    const [products, active, categories, brands, quotes, customers] = await Promise.all([
      prisma.products.count({ where: { deleted_at: null } }),
      prisma.products.count({ where: { deleted_at: null, status: "ACTIVE" } }),
      prisma.categories.count({ where: { is_active: true } }),
      prisma.brands.count({ where: { is_active: true } }),
      prisma.quote_requests.count({ where: { status: "PENDING" } }),
      prisma.customers.count()
    ]);
    return { success: true, data: { products, activeProducts: active, categories, brands, pendingQuotes: quotes, customers } };
  });
}
