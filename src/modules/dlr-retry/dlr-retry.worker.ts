import { dlrRetryEngine } from "./dlr-retry.engine.js";
import { pollSubmittedMessagesDlr } from "./dlr-poller.service.js";
import { logger } from "../../utils/logger.js";

let timer: NodeJS.Timeout | null = null;
let isTickRunning = false;
let tickCount = 0;

export function startDlrRetryWorker(intervalMs = 5000) {
  if (timer) return;

  const runTick = async () => {
    if (isTickRunning) return;
    isTickRunning = true;
    tickCount += 1;
    try {
      await dlrRetryEngine.processPendingRetryJobs("revox-retry-worker", 10);
      await dlrRetryEngine.processNotificationOutbox(20);
      if (tickCount % 3 === 1) {
        await pollSubmittedMessagesDlr();
      }
    } catch (err: any) {
      logger.error("DlrRetryWorker", "Tick error", { error: err?.message || String(err) });
    } finally {
      isTickRunning = false;
    }
  };

  timer = setInterval(() => {
    void runTick();
  }, intervalMs);
  timer.unref();
  logger.info("DlrRetryWorker", `Started durable retry & DLR outbox worker (interval=${intervalMs}ms)`);
}

export async function stopDlrRetryWorker() {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
  const startedWait = Date.now();
  while (isTickRunning && Date.now() - startedWait < 3000) {
    await new Promise((r) => setTimeout(r, 100));
  }
  logger.info("DlrRetryWorker", "Stopped gracefully");
}
