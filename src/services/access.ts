import { prisma } from "../config/database";

export async function findActiveAdmin(telegramId: number | string) {
  if (!/^\d+$/.test(String(telegramId))) return null;
  return prisma.app_admins.findFirst({
    where: { telegram_id: BigInt(telegramId), status: "ACTIVE" },
    include: { admin_roles: true }
  });
}

export function canManageCatalog(roleCode: string) {
  return ["SUPER_ADMIN", "PRODUCT_MANAGER"].includes(roleCode);
}

export function canManageStock(roleCode: string) {
  return ["SUPER_ADMIN", "WAREHOUSE"].includes(roleCode);
}

export function canManagePrice(roleCode: string) {
  return ["SUPER_ADMIN", "PRODUCT_MANAGER", "SALES"].includes(roleCode);
}
