import smpp from "smpp";
import { env } from "./config/env.js";
import { attachSessionHandlers } from "./modules/smpp/smpp-pdu.handler.js";
import { smppSessionManager } from "./modules/smpp/smpp-session.manager.js";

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

// Graceful shutdown handling
const handleShutdown = async (signal: string) => {
  console.log(`\n[SMPP] Received ${signal}. Initiating graceful shutdown...`);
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
