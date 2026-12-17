import type { FastifyInstance } from "fastify";
import ExcelJS from "exceljs";
import { z } from "zod";
import { prisma } from "../config/database";
import { canManageCatalog, findActiveAdmin } from "../services/access";
import { slugify, cleanText } from "../utils/text";
import { writeAudit } from "../services/audit";

async function adminFromRequest(request: any) {
  const id = request.headers["x-telegram-user-id"];
  return id ? findActiveAdmin(String(id)) : null;
}

export async function importExportRoutes(app: FastifyInstance) {
  app.get("/admin/products/export", async (request, reply) => {
    const admin = await adminFromRequest(request);
    if (!admin || !canManageCatalog(admin.admin_roles.code)) return reply.code(403).send({ success: false, message: "Không có quyền" });
    const rows = await prisma.products.findMany({
      where: { deleted_at: null },
      include: { categories: true, brands: true, product_identifiers: true, product_prices: true,
        product_inventory: true }, orderBy: { id: "asc" }
    });
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet("Products");
    sheet.columns = [
      { header: "ID", key: "id", width: 12 },
      { header: "Tên sản phẩm", key: "name", width: 45 },
      { header: "Danh mục", key: "category", width: 24 },
      { header: "Thương hiệu", key: "brand", width: 20 },
      { header: "Model", key: "model", width: 24 },
      { header: "SKU", key: "sku", width: 22 },
      { header: "Part Number", key: "partNumber", width: 24 },
      { header: "Mô tả", key: "description", width: 60 },
      { header: "Trạng thái", key: "status", width: 16 },
      { header: "Hiển thị giá", key: "priceVisibility", width: 18 },
      { header: "Giá", key: "price", width: 18 },
      { header: "Tồn kho", key: "stock", width: 14 }
    ];
    for (const p of rows) sheet.addRow({
      id: p.id.toString(), name: p.name, category: p.categories.name,
      brand: p.brands?.name ?? "", model: p.model ?? "",
      sku: p.product_identifiers.find(x => x.identifier_type === "SKU")?.identifier_value ?? "",
      partNumber: p.product_identifiers.find(x => x.identifier_type === "PART_NUMBER")?.identifier_value ?? "",
      description: p.description ?? "", status: p.status,
      priceVisibility: p.product_prices?.price_visibility ?? "HIDDEN",
      price: p.product_prices?.price ? Number(p.product_prices.price) : "",
      stock: p.product_inventory.reduce((n, x) => n + x.quantity, 0)
    });
    sheet.getRow(1).font = { bold: true };
    const buffer = await workbook.xlsx.writeBuffer();
    reply.header("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    reply.header("Content-Disposition", 'attachment; filename="tech-device-products.xlsx"');
    return reply.send(Buffer.from(buffer));
  });

  app.post("/admin/products/import/preview", async (request, reply) => {
    const admin = await adminFromRequest(request);
    if (!admin || !canManageCatalog(admin.admin_roles.code)) return reply.code(403).send({ success: false, message: "Không có quyền" });
    const body = z.object({
      rows: z.array(z.object({
        name: z.string().min(1), category: z.string().min(1),
        brand: z.string().optional(), model: z.string().optional(),
        partNumber: z.string().optional(), sku: z.string().optional(),
        description: z.string().optional()
      })).max(1000)
    }).parse(request.body);
    const categories = await prisma.categories.findMany({ where: { is_active: true } });
    const brands = await prisma.brands.findMany({ where: { is_active: true } });
    const preview = body.rows.map((row, index) => ({
      row: index + 1, ...row,
      matchedCategory: categories.find(c => c.name.toLocaleLowerCase() === row.category.toLocaleLowerCase())?.name ?? null,
      matchedBrand: brands.find(b => b.name.toLocaleLowerCase() === row.brand?.toLocaleLowerCase())?.name ?? null,
      warning: categories.some(c => c.name.toLocaleLowerCase() === row.category.toLocaleLowerCase()) ? null : "Danh mục chưa tồn tại; cần tạo hoặc chọn danh mục."
    }));
    return { success: true, count: preview.length, data: preview };
  });

  app.post("/admin/products/import/commit", async (request, reply) => {
    const admin = await adminFromRequest(request);
    if (!admin || !canManageCatalog(admin.admin_roles.code)) return reply.code(403).send({ success: false, message: "Không có quyền" });
    const body = z.object({
      rows: z.array(z.object({
        name: z.string().min(1).max(300), categoryId: z.coerce.bigint().positive(),
        brandId: z.coerce.bigint().positive().optional(), model: z.string().optional(),
        partNumber: z.string().optional(), sku: z.string().optional(), description: z.string().optional()
      })).max(1000)
    }).parse(request.body);
    const result = await prisma.$transaction(async tx => {
      let created = 0;
      for (const row of body.rows) {
        const slug = `${slugify(row.name)}-${Date.now().toString(36)}-${created}`.slice(0, 350);
        await tx.products.create({
          data: {
            name: row.name, slug, category_id: row.categoryId,
            brand_id: row.brandId ?? null, model: row.model ?? null,
            description: row.description ?? null, short_description: row.description?.slice(0, 490) ?? null,
            status: "DRAFT", product_prices: { create: { price_visibility: "HIDDEN" } },
            product_identifiers: { create: [
              ...(row.sku ? [{ identifier_type: "SKU" as const, identifier_value: row.sku, is_primary: true }] : []),
              ...(row.partNumber ? [{ identifier_type: "PART_NUMBER" as const, identifier_value: row.partNumber, is_primary: !row.sku }] : [])
            ] }
          }
        });
        created++;
      }
      return created;
    });
    await writeAudit({ adminId: admin.id, action: "IMPORT", entityType: "PRODUCT", description: `Excel import: ${result} sản phẩm` });
    return { success: true, imported: result, status: "DRAFT" };
  });
}
