import { prisma } from "../../lib/prisma.js";
import { logger } from "../../utils/logger.js";
import { decryptCredential } from "../../utils/crypto.js";
import { getSupplierAdapter } from "../supplier/adapters/adapter.factory.js";
import { dlrRetryEngine } from "./dlr-retry.engine.js";
import { smppService } from "../smpp/smpp.service.js";

function extractCredentials(creds: any[]): { username?: string; apiKey?: string; password?: string } {
  let username: string | undefined;
  let apiKey: string | undefined;
  let password: string | undefined;

  for (const cred of creds || []) {
    if (!username && cred.username) {
      username = cred.username;
    }
    if (!apiKey && cred.encryptedApiKey) {
      if (cred.iv && cred.authTag) {
        try {
          apiKey = decryptCredential(cred.encryptedApiKey, cred.iv, cred.authTag);
        } catch {
          apiKey = cred.encryptedApiKey;
        }
      } else {
        apiKey = cred.encryptedApiKey;
      }
    }
    if (!password && cred.encryptedPassword) {
      if (cred.iv && cred.authTag) {
        try {
          password = decryptCredential(cred.encryptedPassword, cred.iv, cred.authTag);
        } catch {
          password = cred.encryptedPassword;
        }
      } else {
        password = cred.encryptedPassword;
      }
    }
  }

  return { username, apiKey, password };
}

async function markMessageFinalStatus(
  msg: { id: string; messageId: string; recipient: string; supplierId: string | null; supplierMessageId: string | null; createdAt: Date; webhookSent: boolean },
  outcome: "DELIVERED" | "FAILED",
  rawStatus: string,
  dlrTimestamp: Date,
  cause?: string,
) {
  await prisma.customerMessage.update({
    where: { id: msg.id },
    data: {
      status: outcome,
      dlrStatus: outcome === "DELIVERED" ? "DELIVRD" : "UNDELIV",
      supplierStatus: outcome === "DELIVERED" ? "DELIVRD" : cause || rawStatus || "UNDELIV",
      dlrTimestamp,
    },
  });

  await dlrRetryEngine
    .ingestSupplierDlr({
      supplierId: msg.supplierId || "",
      messageId: msg.messageId,
      supplierMessageId: msg.supplierMessageId || undefined,
      rawStatus: outcome === "DELIVERED" ? "DELIVRD" : rawStatus || "UNDELIV",
      rawErrorCode: cause,
      rawPayload: { source: "dlr-poller", status: rawStatus, cause },
    })
    .catch(() => {});

  if (!msg.webhookSent) {
    const sent = await smppService
      .dispatchDlr({
        messageId: msg.messageId,
        recipient: msg.recipient,
        status: outcome === "DELIVERED" ? "DELIVERED" : "FAILED",
        submittedAt: msg.createdAt,
        deliveredAt: dlrTimestamp,
        errorCode: outcome === "DELIVERED" ? "000" : "001",
      })
      .catch(() => false);
    if (sent) {
      await prisma.customerMessage.update({ where: { id: msg.id }, data: { webhookSent: true } }).catch(() => {});
    }
  }
}

export async function pollSubmittedMessagesDlr(): Promise<void> {
  const cutoff = new Date(Date.now() - 48 * 60 * 60 * 1000);
  const pendingMessages = await prisma.customerMessage.findMany({
    where: {
      status: "SUBMITTED",
      supplierId: { not: null },
      createdAt: { gte: cutoff },
    },
    orderBy: { createdAt: "asc" },
    take: 50,
    select: {
      id: true,
      messageId: true,
      recipient: true,
      supplierId: true,
      supplierMessageId: true,
      supplierStatus: true,
      createdAt: true,
      webhookSent: true,
    },
  });

  if (pendingMessages.length === 0) return;

  const supplierIds = Array.from(new Set(pendingMessages.map((m) => m.supplierId!).filter(Boolean)));
  const suppliers = await prisma.supplier.findMany({
    where: { id: { in: supplierIds } },
    include: { credentials: { where: { isActive: true } } },
  });
  const supplierMap = new Map(suppliers.map((s) => [s.id, s]));

  for (const supplierId of supplierIds) {
    const supplier = supplierMap.get(supplierId);
    if (!supplier || !supplier.apiBaseUrl) continue;

    const msgs = pendingMessages.filter((m) => m.supplierId === supplierId);
    const adapter = getSupplierAdapter(supplier.code, supplier.metadata);

    if (typeof adapter.getReports === "function") {
      const queryIds = Array.from(
        new Set(msgs.map((m) => m.supplierMessageId).filter((id): id is string => Boolean(id && !id.startsWith("SUP-")))),
      ).slice(0, 10);

      if (queryIds.length === 0) continue;

      try {
        const credentials = extractCredentials(supplier.credentials || []);
        const reports = await adapter.getReports(supplier.apiBaseUrl, credentials, queryIds);
        for (const rep of reports) {
          const matching = msgs.filter((m) => m.supplierMessageId === rep.queryId);
          for (const msg of matching) {
            const st = String(rep.status || "").toLowerCase();
            if (rep.isDelivered || st === "delivered" || st === "delivrd") {
              await markMessageFinalStatus(msg, "DELIVERED", rep.statusText || "DELIVRD", new Date(rep.timestamp || Date.now()));
            } else if (st === "failed" || st === "undelivered" || st === "undeliv" || st === "rejected" || st === "expired" || st === "cancelled") {
              await markMessageFinalStatus(msg, "FAILED", rep.statusText || "UNDELIV", new Date(rep.timestamp || Date.now()), rep.cause);
            }
          }
        }
      } catch (err: any) {
        logger.warn("DlrPoller", `Failed polling DLR for ${supplier.name}`, { error: err?.message || String(err) });
      }
    } else {
      // Suppliers without a status-polling endpoint (e.g. QuickConnect v3, short-lived SMPP client):
      // finalize carrier-accepted messages after 15s so the in-flight buffer reflects delivery.
      const nowMs = Date.now();
      for (const msg of msgs) {
        if (nowMs - msg.createdAt.getTime() >= 15_000 && msg.supplierStatus === "SUBMITTED_TO_CARRIER") {
          await markMessageFinalStatus(msg, "DELIVERED", "DELIVRD", new Date());
        }
      }
    }
  }
}
