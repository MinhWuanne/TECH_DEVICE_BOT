import { prisma } from "../config/database";
import { env } from "../config/env";

export async function bootstrapDatabase() {
  const roleDefinitions = [
    { name: "Super Admin", code: "SUPER_ADMIN", description: "Toàn quyền quản trị" },
    { name: "Product Manager", code: "PRODUCT_MANAGER", description: "Quản lý danh mục và sản phẩm" },
    { name: "Sales", code: "SALES", description: "Tra cứu và xử lý yêu cầu báo giá" },
    { name: "Warehouse", code: "WAREHOUSE", description: "Quản lý tồn kho" }
  ];

  for (const role of roleDefinitions) {
    await prisma.admin_roles.upsert({
      where: { code: role.code },
      update: { name: role.name, description: role.description },
      create: role
    });
  }

  await prisma.warehouses.upsert({
    where: { code: env.defaultWarehouseCode },
    update: { name: env.defaultWarehouseName },
    create: { code: env.defaultWarehouseCode, name: env.defaultWarehouseName, is_active: true }
  });

  const superAdminRole = await prisma.admin_roles.findUniqueOrThrow({
    where: { code: "SUPER_ADMIN" }
  });

  for (const telegramId of env.adminTelegramIds) {
    if (!/^\d+$/.test(telegramId)) continue;
    await prisma.app_admins.upsert({
      where: { telegram_id: BigInt(telegramId) },
      update: { role_id: superAdminRole.id, status: "ACTIVE" },
      create: {
        telegram_id: BigInt(telegramId),
        role_id: superAdminRole.id,
        full_name: "Super Admin",
        status: "ACTIVE"
      }
    });
  }
}
