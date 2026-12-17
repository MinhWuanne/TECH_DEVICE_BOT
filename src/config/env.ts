import "dotenv/config";

function required(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`Missing required environment variable: ${name}`);
  return value;
}

export const env = {
  port: Number(process.env.PORT ?? 3000),
  databaseUrl: required("DATABASE_URL"),
  adminApiKey: process.env.ADMIN_API_KEY?.trim() ?? "",
  adminBotToken: process.env.ADMIN_BOT_TOKEN?.trim() ?? "",
  clientBotToken: process.env.CLIENT_BOT_TOKEN?.trim() ?? "",
  adminTelegramIds: (process.env.ADMIN_TELEGRAM_IDS ?? "").split(",").map(v => v.trim()).filter(Boolean),
  publicWebsiteUrl: process.env.PUBLIC_WEBSITE_URL?.trim() ?? "",
  defaultWarehouseCode: process.env.DEFAULT_WAREHOUSE_CODE?.trim() || "MAIN",
  defaultWarehouseName: process.env.DEFAULT_WAREHOUSE_NAME?.trim() || "Kho chính"
};

if (!Number.isInteger(env.port) || env.port < 1 || env.port > 65535) throw new Error("PORT must be a valid TCP port");
