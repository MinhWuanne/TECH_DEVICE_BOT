import { prisma } from "../config/database";
import { slugify } from "../utils/text";
import { writeAudit } from "./audit";

function uniqueSlug(base: string, suffix: string) {
  return `${slugify(base)}-${suffix}`.slice(0, 350);
}

export async function listCategories() {
  return prisma.categories.findMany({
    where: { is_active: true }, orderBy: [{ sort_order: "asc" }, { name: "asc" }],
    include: { categories: true, _count: { select: { products: true } } }
  });
}

export async function createCategory(input: { name: string; parentId?: bigint; description?: string; adminId?: bigint }) {
  const category = await prisma.categories.create({
    data: { name: input.name.trim(), slug: uniqueSlug(input.name, Date.now().toString(36)), parent_id: input.parentId ?? null, description: input.description ?? null }
  });
  await writeAudit({ adminId: input.adminId, action: "CREATE", entityType: "CATEGORY", entityId: category.id, description: `Tạo danh mục ${category.name}` });
  return category;
}

export async function listBrands() {
  return prisma.brands.findMany({ where: { is_active: true }, orderBy: { name: "asc" }, include: { _count: { select: { products: true } } } });
}

export async function createBrand(name: string, adminId?: bigint) {
  const brand = await prisma.brands.create({ data: { name: name.trim(), slug: uniqueSlug(name, Date.now().toString(36)) } });
  await writeAudit({ adminId, action: "CREATE", entityType: "BRAND", entityId: brand.id, description: `Tạo thương hiệu ${brand.name}` });
  return brand;
}

export async function listProducts(input: { q?: string; categoryId?: bigint; brandId?: bigint; status?: string; page?: number; pageSize?: number }) {
  const page = Math.max(1, input.page ?? 1);
  const pageSize = Math.min(100, Math.max(1, input.pageSize ?? 20));
  const where: any = { deleted_at: null };
  if (input.status) where.status = input.status;
  if (input.categoryId) where.category_id = input.categoryId;
  if (input.brandId) where.brand_id = input.brandId;
  if (input.q) where.OR = [
    { name: { contains: input.q } }, { model: { contains: input.q } },
    { description: { contains: input.q } },
    { product_identifiers: { some: { identifier_value: { contains: input.q } } } }
  ];
  const [items, total] = await prisma.$transaction([
    prisma.products.findMany({
      where, skip: (page - 1) * pageSize, take: pageSize, orderBy: { updated_at: "desc" },
      include: { categories: true, brands: true, product_identifiers: true, product_prices: true, product_inventory: { include: { warehouses: true } } }
    }),
    prisma.products.count({ where })
  ]);
  return { items, total, page, pageSize, pages: Math.ceil(total / pageSize) };
}

export async function getProduct(id: bigint, publicView = false) {
  const product = await prisma.products.findFirst({
    where: { id, deleted_at: null, ...(publicView ? { status: "ACTIVE" as const } : {}) },
    include: { categories: true, brands: true, units: true, product_identifiers: true,
      product_attribute_values: { include: { product_attributes: true } }, product_prices: true,
      product_inventory: { include: { warehouses: true } }, product_images: { orderBy: { sort_order: "asc" } } }
  });
  if (!product) return null;
  const totalStock = product.product_inventory.reduce((sum, row) => sum + row.quantity, 0);
  const price = product.product_prices;
  return {
    ...product, total_stock: totalStock,
    ...(publicView && price?.price_visibility !== "PUBLIC"
      ? { product_prices: { price_visibility: price?.price_visibility ?? "HIDDEN", currency: "VND" } }
      : {})
  };
}

export async function createProduct(input: {
  name: string; categoryId: bigint; brandId?: bigint; model?: string; description?: string;
  partNumber?: string; sku?: string; status?: "DRAFT" | "ACTIVE"; adminId?: bigint;
}) {
  const product = await prisma.products.create({
    data: {
      name: input.name.trim(), slug: uniqueSlug(input.name, Date.now().toString(36)),
      category_id: input.categoryId, brand_id: input.brandId ?? null, model: input.model ?? null,
      description: input.description ?? null, short_description: input.description?.slice(0, 490) ?? null,
      status: input.status ?? "DRAFT", product_prices: { create: { price_visibility: "HIDDEN" } },
      ...(input.partNumber || input.sku ? { product_identifiers: { create: [
        ...(input.sku ? [{ identifier_type: "SKU" as const, identifier_value: input.sku, is_primary: true }] : []),
        ...(input.partNumber ? [{ identifier_type: "PART_NUMBER" as const, identifier_value: input.partNumber, is_primary: !input.sku }] : [])
      ] } } : {})
    },
    include: { categories: true, brands: true, product_identifiers: true }
  });
  await writeAudit({ adminId: input.adminId, action: "CREATE", entityType: "PRODUCT", entityId: product.id,
    description: `Tạo sản phẩm ${product.name}`, newData: { name: product.name, category_id: product.category_id } });
  return product;
}

export async function updateProductStatus(id: bigint, status: string, adminId?: bigint) {
  const product = await prisma.products.update({ where: { id }, data: { status: status as any } });
  await writeAudit({ adminId, action: "UPDATE_STATUS", entityType: "PRODUCT", entityId: id, description: `Đổi trạng thái ${product.name} thành ${status}` });
  return product;
}

export async function setProductPrice(input: { productId: bigint; visibility: "HIDDEN" | "PUBLIC" | "ON_REQUEST"; price?: number; adminId?: bigint }) {
  const data = { price_visibility: input.visibility, price: input.visibility === "PUBLIC" ? input.price ?? null : null, updated_by: input.adminId ?? null };
  const result = await prisma.product_prices.upsert({ where: { product_id: input.productId }, update: data, create: { product_id: input.productId, ...data } });
  await writeAudit({ adminId: input.adminId, action: "SET_PRICE", entityType: "PRODUCT", entityId: input.productId, description: `Cập nhật trạng thái giá: ${input.visibility}` });
  return result;
}

export async function adjustStock(input: { productId: bigint; quantity: number; type: "IMPORT" | "EXPORT" | "ADJUSTMENT" | "RETURN" | "DAMAGE"; note?: string; adminId?: bigint }) {
  if (!Number.isInteger(input.quantity) || input.quantity < 0) throw new Error("Số lượng phải là số nguyên không âm");
  const warehouse = await prisma.warehouses.findFirst({ where: { is_active: true }, orderBy: { id: "asc" } });
  if (!warehouse) throw new Error("Chưa có kho hàng. Hãy khởi động lại ứng dụng để tạo kho mặc định.");
  return prisma.$transaction(async tx => {
    const product = await tx.products.findUnique({ where: { id: input.productId }, select: { id: true, status: true } });
    if (!product) throw new Error("Không tìm thấy sản phẩm");
    const current = await tx.product_inventory.findUnique({ where: { product_id_warehouse_id: { product_id: input.productId, warehouse_id: warehouse.id } } });
    const before = current?.quantity ?? 0;
    let after = before;
    if (input.type === "IMPORT" || input.type === "RETURN") after += input.quantity;
    else if (input.type === "EXPORT" || input.type === "DAMAGE") after -= input.quantity;
    else after = input.quantity;
    if (after < 0) throw new Error("Tồn kho không đủ để xuất số lượng này");
    await tx.product_inventory.upsert({
      where: { product_id_warehouse_id: { product_id: input.productId, warehouse_id: warehouse.id } },
      update: { quantity: after }, create: { product_id: input.productId, warehouse_id: warehouse.id, quantity: after }
    });
    const movement = await tx.inventory_movements.create({
      data: { product_id: input.productId, warehouse_id: warehouse.id, movement_type: input.type,
        quantity: input.quantity, quantity_before: before, quantity_after: after, note: input.note ?? null, created_by: input.adminId ?? null }
    });
    if (product.status === "ACTIVE" && after === 0) await tx.products.update({ where: { id: input.productId }, data: { status: "OUT_OF_STOCK" } });
    if (product.status === "OUT_OF_STOCK" && after > 0) await tx.products.update({ where: { id: input.productId }, data: { status: "ACTIVE" } });
    return { before, after, movement };
  });
}
