import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { prisma } from "../config/database";
import { adjustStock, createBrand, createCategory, createProduct, getProduct, listBrands, listCategories, listProducts, setProductPrice, updateProductStatus } from "../services/catalog";
import { canManageCatalog, canManagePrice, canManageStock, findActiveAdmin } from "../services/access";

const idSchema = z.coerce.bigint().positive();
const productStatus = z.enum(["DRAFT", "ACTIVE", "INACTIVE", "OUT_OF_STOCK", "DISCONTINUED"]);
const visibility = z.enum(["HIDDEN", "PUBLIC", "ON_REQUEST"]);
const movement = z.enum(["IMPORT", "EXPORT", "ADJUSTMENT", "RETURN", "DAMAGE"]);

async function adminContext(request: any) {
  const headerId = request.headers["x-telegram-user-id"];
  if (!headerId) return null;
  return findActiveAdmin(String(headerId));
}

export async function catalogRoutes(app: FastifyInstance) {
  app.get("/categories", async () => ({ success: true, data: await listCategories() }));
  app.get("/brands", async () => ({ success: true, data: await listBrands() }));

  app.get("/products", async (request) => {
    const q = z.object({
      q: z.string().optional(), categoryId: z.coerce.bigint().optional(),
      brandId: z.coerce.bigint().optional(), status: productStatus.optional(),
      page: z.coerce.number().int().positive().default(1),
      pageSize: z.coerce.number().int().positive().max(100).default(20)
    }).parse(request.query);
    const result = await listProducts(q);
    return { success: true, ...result };
  });

  app.get("/products/:id", async (request, reply) => {
    const { id } = z.object({ id: idSchema }).parse(request.params);
    const product = await getProduct(id);
    if (!product) return reply.code(404).send({ success: false, message: "Không tìm thấy sản phẩm" });
    return { success: true, data: product };
  });

  app.get("/public/products", async (request) => {
    const q = z.object({
      q: z.string().optional(), categoryId: z.coerce.bigint().optional(),
      page: z.coerce.number().int().positive().default(1)
    }).parse(request.query);
    const result = await listProducts({ ...q, status: "ACTIVE", pageSize: 20 });
    const items = result.items.map((p: any) => {
      const price = p.product_prices;
      const stock = p.product_inventory.reduce((sum: number, row: any) => sum + row.quantity, 0);
      return {
        id: p.id.toString(), name: p.name, model: p.model,
        description: p.short_description, category: p.categories.name,
        brand: p.brands?.name ?? null, identifiers: p.product_identifiers,
        stock, price_visibility: price?.price_visibility ?? "HIDDEN",
        ...(price?.price_visibility === "PUBLIC" && price.price !== null
          ? { price: Number(price.price), currency: price.currency } : {})
      };
    });
    return { success: true, data: items, pagination: { total: result.total, page: result.page, pages: result.pages } };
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
      name: z.string().min(2).max(300), categoryId: idSchema,
      brandId: idSchema.optional(), model: z.string().max(200).optional(),
      description: z.string().optional(), partNumber: z.string().max(200).optional(),
      sku: z.string().max(200).optional(), status: z.enum(["DRAFT", "ACTIVE"]).default("DRAFT")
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
    const body = z.object({
      visibility, price: z.number().nonnegative().optional()
    }).parse(request.body);
    if (body.visibility === "PUBLIC" && body.price === undefined) return reply.code(400).send({ success: false, message: "Giá công khai cần có price" });
    return { success: true, data: await setProductPrice({ productId: id, ...body, adminId: admin.id }) };
  });

  app.post("/admin/products/:id/stock", async (request, reply) => {
    const admin = await adminContext(request);
    if (!admin || !canManageStock(admin.admin_roles.code)) return reply.code(403).send({ success: false, message: "Không có quyền" });
    const { id } = z.object({ id: idSchema }).parse(request.params);
    const body = z.object({
      type: movement, quantity: z.number().int().nonnegative(),
      note: z.string().max(2000).optional()
    }).parse(request.body);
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
