
import { PrismaClient } from "@prisma/client";

export const prisma = new PrismaClient({
  log: ["warn", "error"]
});

export async function connectDatabase(): Promise<void> {
  await prisma.$connect();

  // Kiểm tra database có phản hồi truy vấn hay không.
  await prisma.$queryRaw`SELECT 1`;

  console.log("MariaDB connection successful!");
}
