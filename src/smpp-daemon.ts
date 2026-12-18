import smpp from "smpp";
import { env } from "./config/env.js";
import { prisma } from "./lib/prisma.js";
import { attachSessionHandlers } from "./modules/smpp/smpp-pdu.handler.js";
import { smppSessionManager } from "./modules/smpp/smpp-session.manager.js";
import { smppService } from "./modules/smpp/smpp.service.js";

const port = env.SMPP_PORT || 2775;
const host = env.SMPP_HOST || "0.0.0.0";

console.log("====================================================");
console.log("   WEBSTUDIOSMS SMPP v3.4 TCP DAEMON INITIALIZING   ");
console.log("====================================================");

const server = smpp.createServer((session) => {
  const socket = (session as any).socket;
  const rawIp = session.remoteAddress || socket?.remoteAddress || "127.0.0.1";
  const remoteIp = rawIp.startsWith("::ffff:") ? rawIp.replace("::ffff:", "") : rawIp;
  console.log(`[SMPP] Inbound TCP connection received from ${remoteIp}`);
  attachSessionHandlers(session);
});

server.listen(port, host, () => {
  smppSessionManager.setListening(true);
  console.log(`[SMPP] Server listening on ${host}:${port} (SMPP v3.4)`);
  console.log(`[SMPP] Ready to accept transceiver, transmitter, and receiver binds.`);
});

server.on("error", (err: Error) => {
  console.error(`[SMPP] Server socket error: ${err.message}`);
});

let dlrDispatchRunning = false;
const dlrDispatchTimer = setInterval(() => {
  if (dlrDispatchRunning) return;
  const activeCustomerIds = smppSessionManager.getActiveDlrCustomerIds();
  if (activeCustomerIds.length === 0) return;

  dlrDispatchRunning = true;
  (async () => {
    try {
      const cutoff = new Date(Date.now() - 48 * 60 * 60 * 1000);
      const pendingDlrs = await prisma.customerMessage.findMany({
        where: {
          customerId: { in: activeCustomerIds },
          webhookSent: false,
          status: { in: ["DELIVERED", "FAILED"] },
          createdAt: { gte: cutoff },
        },
        orderBy: { createdAt: "asc" },
        take: 50,
        select: {
          id: true,
          messageId: true,
          recipient: true,
          status: true,
          createdAt: true,
          dlrTimestamp: true,
        },
      });

      for (const msg of pendingDlrs) {
        const sent = await smppService
          .dispatchDlr({
            messageId: msg.messageId,
            recipient: msg.recipient,
            status: msg.status === "DELIVERED" ? "DELIVERED" : "FAILED",
            submittedAt: msg.createdAt,
            deliveredAt: msg.dlrTimestamp || new Date(),
            errorCode: msg.status === "DELIVERED" ? "000" : "001",
          })
          .catch(() => false);

        if (sent) {
          await prisma.customerMessage
            .update({ where: { id: msg.id }, data: { webhookSent: true } })
            .catch(() => {});
        }
      }
    } catch (err: any) {
      console.error(`[SMPP] Pending DLR dispatcher error: ${err?.message || err}`);
    } finally {
      dlrDispatchRunning = false;
    }
  })();
}, 3000);
dlrDispatchTimer.unref();

// Graceful shutdown handling
const handleShutdown = async (signal: string) => {
  console.log(`\n[SMPP] Received ${signal}. Initiating graceful shutdown...`);
  clearInterval(dlrDispatchTimer);
  smppSessionManager.setListening(false);

  try {
    await smppSessionManager.closeAllSessions(`DAEMON_${signal}`);
    console.log("[SMPP] All active sessions unbound and closed.");
  } catch (err: any) {
    console.error("[SMPP] Error closing sessions:", err.message);
  }

  server.close(() => {
    console.log("[SMPP] TCP server closed. Exiting process.");
    process.exit(0);
  });

  // Force exit if sockets do not terminate within 5s
  setTimeout(() => {
    console.warn("[SMPP] Forcefully terminating process after 5s timeout.");
    process.exit(1);
  }, 5000).unref();
};

process.on("SIGTERM", () => void handleShutdown("SIGTERM"));
process.on("SIGINT", () => void handleShutdown("SIGINT"));
