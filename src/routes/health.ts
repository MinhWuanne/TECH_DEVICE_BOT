
import { FastifyInstance } from "fastify";
import { prisma } from "../config/database.js";

export async function healthRoutes(app: FastifyInstance) {
  // Kiểm tra Backend
  app.get("/health", async () => {
    return {
      success: true,
      message: "Tech Device Bot API is running",
      timestamp: new Date().toISOString()
    };
  });

  // Kiểm tra MariaDB
  app.get("/health/database", async (_request, reply) => {
    try {
      await prisma.$queryRaw`SELECT 1`;

      return {
        success: true,
        message: "Database connection successful",
        database: "tech_device_bot"
      };
    } catch (error) {
      app.log.error(error);

      return reply.code(503).send({
        success: false,
        message: "Database connection failed"
      });
    }
  });
}
