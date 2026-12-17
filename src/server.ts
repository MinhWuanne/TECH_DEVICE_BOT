import "dotenv/config";
import Fastify from "fastify";
import cors from "@fastify/cors";
import helmet from "@fastify/helmet";

import { connectDatabase, prisma } from "./config/database";
import { healthRoutes } from "./routes/health";

const app = Fastify({
  logger: true
});

async function startServer() {
  try {
    // Kết nối database trước khi mở API
    await connectDatabase();

    // Cấu hình bảo mật HTTP
    await app.register(helmet);

    // Cấu hình CORS
    await app.register(cors, {
      origin: false
    });

    // Đăng ký các API
    await app.register(healthRoutes, {
      prefix: "/api"
    });

    // Khởi động máy chủ
    const port = Number(process.env.PORT) || 3000;

    await app.listen({
      port,
      host: "127.0.0.1"
    });

    console.log("--------------------------------");
    console.log("TECH DEVICE BOT BACKEND");
    console.log(`Server: http://localhost:${port}`);
    console.log(`Health: http://localhost:${port}/api/health`);
    console.log("--------------------------------");

  } catch (error) {
    app.log.error(error);
    await prisma.$disconnect();
    process.exit(1);
  }
}

// Đóng kết nối khi dừng ứng dụng
const shutdown = async () => {
  await app.close();
  await prisma.$disconnect();
  process.exit(0);
};

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

startServer();
