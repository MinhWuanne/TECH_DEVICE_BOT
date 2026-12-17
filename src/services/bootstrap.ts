import { prisma } from "../config/database";
import { env } from "../config/env";
import { slugify } from "../utils/text";

const defaultCategories = [
  "Phần mềm & bản quyền", "Máy chủ", "Máy tính", "CPU", "RAM",
  "Lưu trữ", "Card đồ họa", "Thiết bị mạng", "Thiết bị ngoại vi",
  "Linh kiện & phụ kiện", "Thiết bị khác"
];

export async function bootstrapDatabase() {
  const roles = [
    { name: "Super Admin", code: "SUPER_ADMIN", description: "Toàn quyền quản trị" },
    { name: "Product Manager", code: "PRODUCT_MANAGER", description: "Quản lý danh mục và sản phẩm" },
    { name: "Sales", code: "SALES", description: "Tra cứu và xử lý yêu cầu báo giá" },
    { name: "Warehouse", code: "WAREHOUSE", description: "Quản lý tồn kho" }
  ];
  for (const role of roles) await prisma.admin_roles.upsert({
    where: { code: role.code }, update: { name: role.name, description: role.description }, create: role
  });

  await prisma.warehouses.upsert({
    where: { code: env.defaultWarehouseCode },
    update: { name: env.defaultWarehouseName },
    create: { code: env.defaultWarehouseCode, name: env.defaultWarehouseName, is_active: true }
  });

  for (const [index, name] of defaultCategories.entries()) {
    const exists = await prisma.categories.findFirst({ where: { name } });
    if (!exists) await prisma.categories.create({
      data: { name, slug: `${slugify(name)}-${index + 1}`, sort_order: 100 + index * 10, is_active: true }
    });
  }

  const superAdminRole = await prisma.admin_roles.findUniqueOrThrow({ where: { code: "SUPER_ADMIN" } });
  for (const id of env.adminTelegramIds) {
    if (!/^\d+$/.test(id)) continue;
    await prisma.app_admins.upsert({
      where: { telegram_id: BigInt(id) },
      update: { role_id: superAdminRole.id, status: "ACTIVE" },
      create: { telegram_id: BigInt(id), role_id: superAdminRole.id, full_name: "Super Admin", status: "ACTIVE" }
    });
  }
}
