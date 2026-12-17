import { app } from "./app.js";
import { env } from "./config/env.js";
import { prisma } from "./lib/prisma.js";
import { logger } from "./utils/logger.js";
import { startDlrRetryWorker, stopDlrRetryWorker } from "./modules/dlr-retry/dlr-retry.worker.js";

const server = app.listen(env.PORT, () => {
  logger.info("Server", `WebstudioSMS API running on http://localhost:${env.PORT} [${env.NODE_ENV}]`);
  startDlrRetryWorker();
});

const shutdown = async (signal: string) => {
  logger.info("Server", `${signal} received, shutting down...`);
  await stopDlrRetryWorker();
  server.close(async () => {
    await prisma.$disconnect();
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 10_000).unref();
};

process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("unhandledRejection", (reason) => {
  logger.error("Server", "Unhandled rejection", { reason: reason instanceof Error ? reason.message : String(reason) });
});
