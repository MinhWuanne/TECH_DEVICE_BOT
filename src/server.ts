import "dotenv/config";
import Fastify from "fastify";
import cors from "@fastify/cors";
import helmet from "@fastify/helmet";
import { ZodError } from "zod";
import { connectDatabase, prisma } from "./config/database";
import { env } from "./config/env";
import { healthRoutes } from "./routes/health";
import { catalogRoutes } from "./routes/catalog";
import { importExportRoutes } from "./routes/import-export";
import { bootstrapDatabase } from "./services/bootstrap";
import { createAdminBot } from "./bots/admin";
import { createClientBot } from "./bots/client";

const app = Fastify({ logger: true, bodyLimit: 10 * 1024 * 1024 });

async function startServer() {
  try {
    await connectDatabase();
    await bootstrapDatabase();

    await app.register(helmet);
    await app.register(cors, { origin: false });

    app.setErrorHandler((error, _request, reply) => {
      if (error instanceof ZodError) {
        return reply.code(400).send({ success: false, message: "Dữ liệu không hợp lệ", errors: error.issues });
      }
      app.log.error(error);
      return reply.code(500).send({ success: false, message: "Internal server error" });
    });

    await app.register(healthRoutes, { prefix: "/api" });
    await app.register(catalogRoutes, { prefix: "/api" });
    await app.register(importExportRoutes, { prefix: "/api" });

    await app.listen({ port: env.port, host: "127.0.0.1" });

    const adminBot = createAdminBot();
    const clientBot = createClientBot();

    // Start each bot independently so one Telegram connection cannot block the other.
    if (adminBot) {
      app.log.info("Starting Admin Telegram Bot...");
      void adminBot.launch()
        .then(() => app.log.info("Admin Telegram Bot started"))
        .catch(error => app.log.error({ err: error }, "Admin Telegram Bot failed to start"));
    } else {
      app.log.warn("ADMIN_BOT_TOKEN not configured; Admin Bot is disabled");
    }

    if (clientBot) {
      app.log.info("Starting Client Telegram Bot...");
      void clientBot.launch()
        .then(() => app.log.info("Client Telegram Bot started"))
        .catch(error => app.log.error({ err: error }, "Client Telegram Bot failed to start"));
    } else {
      app.log.warn("CLIENT_BOT_TOKEN not configured; Client Bot is disabled");
    }

    console.log("--------------------------------");
    console.log("TECH DEVICE BOT BACKEND");
    console.log(`Server: http://localhost:${env.port}`);
    console.log(`Health: http://localhost:${env.port}/api/health`);
    console.log("--------------------------------");

    const shutdown = async () => {
      adminBot?.stop("SIGTERM");
      clientBot?.stop("SIGTERM");
      await app.close();
      await prisma.$disconnect();
      process.exit(0);
    };

    process.once("SIGINT", shutdown);
    process.once("SIGTERM", shutdown);
  } catch (error) {
    app.log.error(error);
    await prisma.$disconnect();
    process.exit(1);
  }
}

void startServer();
