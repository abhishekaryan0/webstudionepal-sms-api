import crypto from "crypto";
import { prisma } from "../../lib/prisma.js";
import { decryptCredential } from "../../utils/crypto.js";
import { getSupplierAdapter, isBulkSmsBdSupplier } from "../supplier/adapters/adapter.factory.js";
import { routingEngineService } from "../switching/routing-engine.service.js";
import { normalizeSupplierDlr } from "./dlr-normalization.js";
import { dlrPolicyService, EffectiveRetryPolicy } from "./dlr-policy.service.js";
import { dlrMetricsService } from "./dlr-metrics.service.js";

export interface IngestSupplierDlrInput {
  supplierId?: string | null;
  supplierMessageId?: string | null;
  messageId?: string | null;
  attemptId?: string | null;
  rawStatus: string;
  rawErrorCode?: string | null;
  rawPayload?: Record<string, any>;
  eventTimestamp?: Date;
  deduplicationKey?: string;
  isSubmissionTimeout?: boolean;
}

function computeRetryDelayMs(policy: EffectiveRetryPolicy, attemptNumber: number): number {
  const baseMs = Math.max(1, policy.retryDelaySeconds) * 1000;
  let delayMs = baseMs;
  if (policy.backoffStrategy === "LINEAR") {
    delayMs = baseMs * Math.max(1, attemptNumber);
  } else if (policy.backoffStrategy === "EXPONENTIAL") {
    delayMs = baseMs * Math.pow(2, Math.max(0, attemptNumber - 1));
  }
  // Bounded jitter +/-15%
  const jitter = Math.floor(delayMs * (Math.random() * 0.3 - 0.15));
  return Math.max(1000, delayMs + jitter);
}

function mapNormalizedToSmppDlrStatus(normalized: string): "DELIVERED" | "UNDELIVERED" | "EXPIRED" | "FAILED" | "REJECTED" {
  switch (normalized) {
    case "DELIVERED":
      return "DELIVERED";
    case "EXPIRED":
      return "EXPIRED";
    case "REJECTED":
      return "REJECTED";
    case "UNDELIVERABLE":
      return "UNDELIVERED";
    default:
      return "FAILED";
  }
}

export const dlrRetryEngine = {
  /**
   * Ingest a supplier DLR event idempotently, update attempt & logical message lifecycle,
   * handle late DELIVRD (cancelling pending retries), schedule retries for temporary failures,
   * and enqueue at most ONE final customer DLR notification per logical message.
   */
  async ingestSupplierDlr(input: IngestSupplierDlrInput) {
    // 1. Resolve logical message & attempt
    let message: any = null;
    let attempt: any = null;

    if (input.attemptId) {
      attempt = await prisma.supplierAttempt.findUnique({
        where: { id: input.attemptId },
        include: { message: { include: { customer: true } } },
      });
      message = attempt?.message || null;
    }

    if (!message && input.messageId) {
      message = await prisma.customerMessage.findFirst({
        where: { OR: [{ messageId: input.messageId }, { id: input.messageId }] },
        include: { customer: true },
      });
    }

    if (!message && input.supplierMessageId) {
      attempt = await prisma.supplierAttempt.findFirst({
        where: {
          supplierMessageId: input.supplierMessageId,
          ...(input.supplierId ? { supplierId: input.supplierId } : {}),
        },
        orderBy: { createdAt: "desc" },
        include: { message: { include: { customer: true } } },
      });
      message = attempt?.message || null;

      if (!message) {
        message = await prisma.customerMessage.findFirst({
          where: { supplierMessageId: input.supplierMessageId },
          include: { customer: true },
        });
      }
    }

    if (!message) {
      return { processed: false, reason: "MESSAGE_NOT_FOUND" };
    }

    if (!attempt && input.supplierId) {
      attempt = await prisma.supplierAttempt.findFirst({
        where: { messageId: message.id, supplierId: input.supplierId },
        orderBy: { attemptNumber: "desc" },
      });
    }

    const eventTime = input.eventTimestamp || new Date();
    const dedupKey =
      input.deduplicationKey ||
      crypto
        .createHash("sha256")
        .update(
          `${message.id}|${attempt?.id || "none"}|${input.supplierId || message.supplierId || "none"}|${
            input.supplierMessageId || message.supplierMessageId || "none"
          }|${input.rawStatus}|${input.rawErrorCode || ""}`
        )
        .digest("hex");

    // 2. Deduplicate supplier callback
    const existingEvent = await prisma.smsDlrEvent.findUnique({
      where: { deduplicationKey: dedupKey },
    });
    if (existingEvent) {
      return {
        processed: false,
        duplicate: true,
        reason: "DUPLICATE_CALLBACK_IGNORED",
        eventId: existingEvent.id,
      };
    }

    // 3. Resolve customer policy (if enrolled)
    const policy = await dlrPolicyService.resolveEffectivePolicy(
      message.customerId,
      message.mobileCountryId,
      message.mobileNetworkId
    );

    const normalized = normalizeSupplierDlr(input.rawStatus, input.rawErrorCode, {
      isSubmissionTimeout: input.isSubmissionTimeout,
      allowPermanentRetry: policy.retryPermanentFailures,
    });

    const alreadyDelivered = message.status === "DELIVERED" || message.logicalStatus === "DELIVERED";
    const isLate = alreadyDelivered || (attempt && attempt.attemptNumber < message.currentAttempt);

    // 4. Record immutable SmsDlrEvent
    const dlrEvent = await prisma.smsDlrEvent.create({
      data: {
        customerMessageId: message.id,
        attemptId: attempt?.id || null,
        supplierId: input.supplierId || attempt?.supplierId || message.supplierId || null,
        supplierMessageId: input.supplierMessageId || attempt?.supplierMessageId || message.supplierMessageId || null,
        rawPayload: (input.rawPayload || { rawStatus: input.rawStatus, rawErrorCode: input.rawErrorCode }) as any,
        rawStatus: normalized.rawStatus,
        rawErrorCode: normalized.rawErrorCode,
        normalizedStatus: normalized.normalizedStatus,
        failureCategory: normalized.failureCategory,
        isFinal: normalized.isFinal,
        isRetryable: normalized.isRetryable,
        isLate: Boolean(isLate),
        eventTimestamp: eventTime,
        deduplicationKey: dedupKey,
      },
    });

    // 5. Update attempt record with raw + normalized DLR
    if (attempt) {
      await prisma.supplierAttempt.update({
        where: { id: attempt.id },
        data: {
          deliveryStatus: normalized.normalizedStatus,
          rawProviderStatus: normalized.rawStatus,
          providerErrorCode: normalized.rawErrorCode,
          normalizedErrorCode: normalized.normalizedErrorCode,
          failureCategory: normalized.failureCategory,
          isFinal: normalized.isFinal,
          isRetryable: normalized.isRetryable,
          ...(normalized.normalizedStatus === "DELIVERED" ? { deliveredAt: eventTime } : {}),
          ...(normalized.isFinal && normalized.normalizedStatus !== "DELIVERED" ? { failedAt: eventTime } : {}),
        },
      });
    }

    // CASE A: DELIVERED (including late DELIVRD from an earlier attempt!)
    if (normalized.normalizedStatus === "DELIVERED") {
      // Cancel any pending retry jobs immediately
      await prisma.dlrRetryJob.updateMany({
        where: { customerMessageId: message.id, status: { in: ["PENDING", "PROCESSING"] } },
        data: { status: "CANCELLED", reason: isLate ? "Late DELIVRD received" : "Confirmed DELIVRD received" },
      });

      await prisma.customerMessage.update({
        where: { id: message.id },
        data: {
          status: "DELIVERED",
          logicalStatus: "DELIVERED",
          dlrStatus: "DELIVRD",
          supplierStatus: "DELIVRD",
          dlrTimestamp: eventTime,
          deliveredAt: eventTime,
          ...(attempt?.supplierId ? { supplierId: attempt.supplierId } : {}),
          ...(attempt?.supplierMessageId ? { supplierMessageId: attempt.supplierMessageId } : {}),
        },
      });

      const notification = await this.enqueueFinalCustomerDlr(message.id, "DELIVRD", {
        eventId: dlrEvent.id,
        attemptId: attempt?.id || null,
        isLate: Boolean(isLate),
      });

      return {
        processed: true,
        outcome: "DELIVERED",
        isLate: Boolean(isLate),
        eventId: dlrEvent.id,
        notification,
      };
    }

    // If logical message is already DELIVERED, ignore non-delivered late events safely
    if (alreadyDelivered) {
      return {
        processed: true,
        outcome: "IGNORED_ALREADY_DELIVERED",
        eventId: dlrEvent.id,
      };
    }

    // CASE D / E: ENROUTE / ACCEPTED / SUBMISSION_UNKNOWN / UNKNOWN (non-final)
    if (!normalized.isFinal) {
      const nextLogical = normalized.normalizedStatus === "SUBMISSION_UNKNOWN" ? "SUBMISSION_UNKNOWN" : "ENROUTE";
      await prisma.customerMessage.update({
        where: { id: message.id },
        data: {
          logicalStatus: nextLogical,
          supplierStatus: normalized.rawStatus,
        },
      });
      return {
        processed: true,
        outcome: nextLogical,
        retryScheduled: false,
        eventId: dlrEvent.id,
      };
    }

    // CASE B / C: Terminal failure on this attempt (UNDELIVERABLE / EXPIRED / REJECTED)
    const now = new Date();
    const withinDeadline = !message.retryDeadline || now < new Date(message.retryDeadline);
    const hasAttemptsLeft = message.currentAttempt < (policy.enrolled ? policy.maxAttempts : 1);
    const retryAllowedForCategory =
      (normalized.failureCategory === "TEMPORARY" && policy.retryTemporaryFailures) ||
      (normalized.failureCategory === "PERMANENT" && policy.retryPermanentFailures && normalized.isRetryable);

    const canScheduleRetry =
      Boolean(message.intelligentRetryEnabled) &&
      policy.enrolled &&
      policy.retryEnabled &&
      normalized.isRetryable &&
      retryAllowedForCategory &&
      hasAttemptsLeft &&
      withinDeadline;

    if (canScheduleRetry) {
      const nextAttemptNumber = message.currentAttempt + 1;
      const delayMs = computeRetryDelayMs(policy, message.currentAttempt);
      const nextRunAt = new Date(now.getTime() + delayMs);

      await prisma.customerMessage.update({
        where: { id: message.id },
        data: {
          logicalStatus: "RETRY_SCHEDULED",
          supplierStatus: normalized.rawStatus,
          dlrTimestamp: eventTime,
        },
      });

      const retryJob = await prisma.dlrRetryJob.upsert({
        where: {
          customerMessageId_attemptNumber: {
            customerMessageId: message.id,
            attemptNumber: nextAttemptNumber,
          },
        },
        create: {
          customerMessageId: message.id,
          customerId: message.customerId,
          attemptNumber: nextAttemptNumber,
          failedAttemptId: attempt?.id || null,
          status: "PENDING",
          nextRunAt,
          reason: `${normalized.normalizedStatus}:${normalized.normalizedErrorCode}`,
        },
        update: {},
      });

      // Do NOT send final failure DLR while an eligible retry is pending
      return {
        processed: true,
        outcome: "RETRY_SCHEDULED",
        retryScheduled: true,
        retryJobId: retryJob.id,
        nextAttemptNumber,
        nextRunAt: nextRunAt.toISOString(),
        eventId: dlrEvent.id,
      };
    }

    // Final failure (permanent failure, retries exhausted, deadline passed, or non-enrolled)
    const finalDbStatus =
      normalized.normalizedStatus === "REJECTED"
        ? "REJECTED"
        : normalized.normalizedStatus === "UNDELIVERABLE"
        ? "UNDELIVERED"
        : "FAILED";
    const finalDlrCode =
      normalized.normalizedStatus === "EXPIRED"
        ? "EXPIRED"
        : normalized.normalizedStatus === "REJECTED"
        ? "REJECTD"
        : "UNDELIV";

    await prisma.customerMessage.update({
      where: { id: message.id },
      data: {
        status: finalDbStatus,
        logicalStatus: normalized.normalizedStatus,
        dlrStatus: finalDlrCode,
        supplierStatus: normalized.rawStatus,
        dlrTimestamp: eventTime,
      },
    });

    const notification = await this.enqueueFinalCustomerDlr(message.id, finalDlrCode, {
      eventId: dlrEvent.id,
      errorCode: normalized.normalizedErrorCode,
      failureCategory: normalized.failureCategory,
    });

    return {
      processed: true,
      outcome: normalized.normalizedStatus,
      retryScheduled: false,
      eventId: dlrEvent.id,
      notification,
    };
  },

  /**
   * Process due DlrRetryJob entries safely (concurrency-safe locking, outside long DB transactions).
   */
  async processPendingRetryJobs(workerId = "dlr-retry-worker", batchSize = 10) {
    const now = new Date();
    const dueJobs = await prisma.dlrRetryJob.findMany({
      where: {
        status: "PENDING",
        nextRunAt: { lte: now },
      },
      orderBy: { nextRunAt: "asc" },
      take: batchSize,
    });

    let processed = 0;
    for (const job of dueJobs) {
      // Atomic claim
      const claim = await prisma.dlrRetryJob.updateMany({
        where: { id: job.id, status: "PENDING" },
        data: { status: "PROCESSING", lockedAt: new Date(), lockedBy: workerId, attempts: { increment: 1 } },
      });
      if (claim.count === 0) continue;

      try {
        await this.executeRetryJob(job.id);
        processed++;
      } catch (err: any) {
        const isDead = job.attempts + 1 >= job.maxJobRetries;
        await prisma.dlrRetryJob.update({
          where: { id: job.id },
          data: {
            status: isDead ? "DEAD_LETTER" : "PENDING",
            nextRunAt: new Date(Date.now() + 15_000),
            lastError: err?.message || "Retry execution error",
          },
        });
      }
    }
    return processed;
  },

  async executeRetryJob(jobId: string) {
    const job = await prisma.dlrRetryJob.findUnique({
      where: { id: jobId },
      include: {
        message: {
          include: {
            customer: true,
            attempts: { orderBy: { attemptNumber: "asc" } },
          },
        },
      },
    });

    if (!job || !job.message) return;
    const msg = job.message;

    // 1. Stop if already delivered (e.g., late DELIVRD)
    if (msg.status === "DELIVERED" || msg.logicalStatus === "DELIVERED") {
      await prisma.dlrRetryJob.update({
        where: { id: job.id },
        data: { status: "CANCELLED", reason: "Message already delivered" },
      });
      return;
    }

    // 2. Verify customer is still enrolled; if disabled mid-flight, stop safely and finalize
    const policy = await dlrPolicyService.resolveEffectivePolicy(
      msg.customerId,
      msg.mobileCountryId,
      msg.mobileNetworkId
    );
    if (!policy.enrolled || !policy.retryEnabled) {
      await prisma.dlrRetryJob.update({
        where: { id: job.id },
        data: { status: "CANCELLED", reason: "Customer enrollment disabled before retry execution" },
      });
      await prisma.customerMessage.update({
        where: { id: msg.id },
        data: { status: "UNDELIVERED", logicalStatus: "UNDELIVERABLE", dlrStatus: "UNDELIV" },
      });
      await this.enqueueFinalCustomerDlr(msg.id, "UNDELIV", { reason: "Customer disabled mid-flight" });
      return;
    }

    // 3. Check validity deadline & max attempts
    const now = new Date();
    if ((msg.retryDeadline && now >= new Date(msg.retryDeadline)) || msg.currentAttempt >= policy.maxAttempts) {
      await prisma.dlrRetryJob.update({
        where: { id: job.id },
        data: { status: "CANCELLED", reason: "Retry deadline or max attempts reached" },
      });
      await prisma.customerMessage.update({
        where: { id: msg.id },
        data: { status: "FAILED", logicalStatus: "EXPIRED", dlrStatus: "EXPIRED" },
      });
      await this.enqueueFinalCustomerDlr(msg.id, "EXPIRED", { reason: "Validity deadline exceeded" });
      return;
    }

    // 4. Select next eligible supplier (excluding already attempted suppliers unless sameSupplierRetryEnabled)
    const attemptedSupplierIds = new Set(msg.attempts.map((a) => a.supplierId));
    const distinctAttemptedCount = attemptedSupplierIds.size;

    const allSuppliers = await prisma.supplier.findMany({
      where: { status: "ACTIVE" },
      include: {
        credentials: { where: { isActive: true }, take: 1 },
      },
    });

    const eligibleSuppliers = allSuppliers.filter((s) => {
      if (!s.apiBaseUrl) return false;
      if (!policy.sameSupplierRetryEnabled && attemptedSupplierIds.has(s.id)) return false;
      if (
        policy.alternativeSupplierRetryEnabled === false &&
        !attemptedSupplierIds.has(s.id)
      ) {
        return false;
      }
      if (
        !attemptedSupplierIds.has(s.id) &&
        distinctAttemptedCount >= 1 + policy.maxAlternativeSuppliers
      ) {
        return false;
      }
      const destSupported =
        s.supportedDestinations.length === 0 ||
        s.supportedDestinations.some((d) => {
          const clean = d.replace("*", "").trim();
          return clean === "" || msg.recipient.startsWith(clean);
        });
      return destSupported;
    });

    if (eligibleSuppliers.length === 0) {
      await prisma.dlrRetryJob.update({
        where: { id: job.id },
        data: { status: "COMPLETED", reason: "No eligible alternative suppliers available" },
      });
      await prisma.customerMessage.update({
        where: { id: msg.id },
        data: { status: "UNDELIVERED", logicalStatus: "UNDELIVERABLE", dlrStatus: "UNDELIV" },
      });
      await this.enqueueFinalCustomerDlr(msg.id, "UNDELIV", { reason: "No alternative suppliers eligible" });
      return;
    }

    // 5. Score suppliers via DLR quality + availability + latency + cost + error rate
    const scores = await dlrMetricsService.scoreSuppliersForRoute(
      eligibleSuppliers.map((s) => s.id),
      { minimumSampleSize: Math.min(20, policy.minimumSampleSize) }
    );

    // Also inspect routing engine preferred supplier for context
    const routeEval = await routingEngineService
      .simulate({
        destinationNumber: msg.recipient,
        customerId: msg.customerId,
        senderId: msg.senderId,
        mcc: msg.mcc,
        mnc: msg.mnc,
        operatorName: msg.operatorName,
        isSimulation: false,
      })
      .catch(() => null);

    eligibleSuppliers.sort((a, b) => {
      const scoreA = scores.get(a.id)?.score ?? 50;
      const scoreB = scores.get(b.id)?.score ?? 50;
      const bonusA = routeEval?.selectedSupplier?.supplierId === a.id ? 5 : 0;
      const bonusB = routeEval?.selectedSupplier?.supplierId === b.id ? 5 : 0;
      return scoreB + bonusB - (scoreA + bonusA);
    });

    const nextSupplier = eligibleSuppliers[0]!;
    const estimatedAttemptCost = (scores.get(nextSupplier.id)?.avgCost || 0.005) * msg.smsCount;
    const currentTotalCost = Number(msg.totalSupplierCost || 0);

    if (
      policy.maxSupplierCostPerMessage !== null &&
      currentTotalCost + estimatedAttemptCost > policy.maxSupplierCostPerMessage
    ) {
      await prisma.dlrRetryJob.update({
        where: { id: job.id },
        data: { status: "COMPLETED", reason: "Max supplier cost per logical message cap reached" },
      });
      await prisma.customerMessage.update({
        where: { id: msg.id },
        data: { status: "UNDELIVERED", logicalStatus: "UNDELIVERABLE", dlrStatus: "UNDELIV" },
      });
      await this.enqueueFinalCustomerDlr(msg.id, "UNDELIV", { reason: "Retry cost cap reached" });
      return;
    }

    // 6. Dispatch to next supplier OUTSIDE any long DB transaction
    const adapter = getSupplierAdapter(nextSupplier.code, nextSupplier.metadata);
    const cred = nextSupplier.credentials[0];
    let apiKey: string | undefined;
    let password: string | undefined;
    if (cred?.encryptedApiKey && cred.iv && cred.authTag) {
      try {
        apiKey = decryptCredential(cred.encryptedApiKey, cred.iv, cred.authTag);
      } catch {
        apiKey = cred.encryptedApiKey;
      }
    } else if (cred?.encryptedApiKey) {
      apiKey = cred.encryptedApiKey;
    }
    if (cred?.encryptedPassword && cred.iv && cred.authTag) {
      try {
        password = decryptCredential(cred.encryptedPassword, cred.iv, cred.authTag);
      } catch {
        password = cred.encryptedPassword;
      }
    } else if (cred?.encryptedPassword) {
      password = cred.encryptedPassword;
    }

    const senderFacing = nextSupplier.defaultSenderId || msg.senderId;
    const dispatchStart = Date.now();
    let dispatchRes: any = null;
    let isTimeout = false;
    let errMsg: string | null = null;

    try {
      dispatchRes = await adapter.sendSms(
        nextSupplier.apiBaseUrl!,
        { username: cred?.username || undefined, apiKey, password },
        { to: msg.recipient, content: msg.content, senderId: senderFacing }
      );
    } catch (err: any) {
      isTimeout = true;
      errMsg = err?.message || "Upstream timeout";
    }
    const latencyMs = Date.now() - dispatchStart;
    const attemptCost = estimatedAttemptCost > 0 ? estimatedAttemptCost : 0.005;
    const isBulkSmsBd = isBulkSmsBdSupplier(nextSupplier.code, nextSupplier.metadata, nextSupplier.name);

    const newAttempt = await prisma.supplierAttempt.create({
      data: {
        messageId: msg.id,
        supplierId: nextSupplier.id,
        routeId: routeEval?.selectedRule?.id || msg.routeId || null,
        routeGroupId: routeEval?.selectedRouteGroup?.id || msg.routeGroupId || null,
        attemptNumber: job.attemptNumber,
        requestPayload: JSON.stringify({ to: msg.recipient, sender: senderFacing, segments: msg.smsCount }),
        responsePayload: JSON.stringify(dispatchRes?.rawResponse || { error: errMsg }),
        statusCode: dispatchRes?.statusCode || (isTimeout ? 504 : 502),
        status: dispatchRes?.success ? "SUCCESS" : isTimeout ? "TIMEOUT" : "FAILED",
        submissionStatus: dispatchRes?.success ? "ACCEPTED" : isTimeout ? "SUBMISSION_UNKNOWN" : "REJECTED",
        deliveryStatus: dispatchRes?.success ? (isBulkSmsBd ? "DELIVERED" : "ENROUTE") : isTimeout ? "SUBMISSION_UNKNOWN" : "REJECTED",
        rawProviderStatus: dispatchRes?.success ? (isBulkSmsBd ? "DELIVRD" : "SUBMITTED_TO_CARRIER") : isTimeout ? "TIMEOUT" : "REJECTED_BY_CARRIER",
        supplierMessageId: dispatchRes?.supplierMessageId || null,
        latencyMs,
        cost: attemptCost,
        errorMessage: dispatchRes?.errorMessage || errMsg,
        acknowledgedAt: new Date(),
      },
    });

    // Update logical message attempt count & separate retry supplier cost (DO NOT re-debit customer wallet)
    await prisma.customerMessage.update({
      where: { id: msg.id },
      data: {
        currentAttempt: job.attemptNumber,
        supplierId: nextSupplier.id,
        supplierMessageId: dispatchRes?.supplierMessageId || msg.supplierMessageId,
        totalSupplierCost: { increment: attemptCost },
        retrySupplierCost: { increment: attemptCost },
        logicalStatus: dispatchRes?.success
          ? isBulkSmsBd
            ? "DELIVERED"
            : "ENROUTE"
          : isTimeout
          ? "SUBMISSION_UNKNOWN"
          : "UNDELIVERABLE",
      },
    });

    await prisma.dlrRetryJob.update({
      where: { id: job.id },
      data: { status: "COMPLETED" },
    });

    if (dispatchRes?.success && isBulkSmsBd) {
      await this.ingestSupplierDlr({
        supplierId: nextSupplier.id,
        attemptId: newAttempt.id,
        messageId: msg.messageId,
        supplierMessageId: dispatchRes.supplierMessageId,
        rawStatus: "DELIVRD",
        rawPayload: dispatchRes.rawResponse || { status: "DELIVRD" },
      });
    } else if (!dispatchRes?.success && !isTimeout) {
      await this.ingestSupplierDlr({
        supplierId: nextSupplier.id,
        attemptId: newAttempt.id,
        messageId: msg.messageId,
        rawStatus: "REJECTED_BY_CARRIER",
        rawErrorCode: `HTTP_${dispatchRes?.statusCode || 502}`,
        rawPayload: dispatchRes?.rawResponse || { error: dispatchRes?.errorMessage },
      });
    } else if (isTimeout) {
      // Ambiguous timeout -> SUBMISSION_UNKNOWN (no blind failover)
      await this.ingestSupplierDlr({
        supplierId: nextSupplier.id,
        attemptId: newAttempt.id,
        messageId: msg.messageId,
        rawStatus: "SUBMISSION_UNKNOWN",
        rawErrorCode: "TIMEOUT",
        isSubmissionTimeout: true,
        rawPayload: { error: errMsg },
      });
    }
  },

  /**
   * Idempotently enqueue at most ONE final customer DLR notification per logical message.
   */
  async enqueueFinalCustomerDlr(
    customerMessageId: string,
    dlrStatus: string,
    metadata?: Record<string, any>
  ) {
    const msg = await prisma.customerMessage.findUnique({
      where: { id: customerMessageId },
      include: { customer: { include: { apiConfiguration: true, webhooks: true } } },
    });
    if (!msg) return null;

    const notificationKey = `FINAL_DLR:${msg.id}`;
    const protocol =
      msg.customer?.connectionType === "SMPP" || msg.customer?.connectionType === "BOTH" ? "SMPP" : "HTTP";

    const existing = await prisma.dlrNotificationOutbox.findUnique({
      where: { notificationKey },
    });
    if (existing) {
      return existing;
    }

    return prisma.dlrNotificationOutbox.create({
      data: {
        customerMessageId: msg.id,
        notificationKey,
        customerId: msg.customerId,
        protocol,
        notificationStatus: "PENDING",
        dlrStatus,
        payload: {
          messageId: msg.messageId,
          recipient: msg.recipient,
          senderId: msg.senderId,
          dlrStatus,
          ...(metadata || {}),
        },
        nextRetryAt: new Date(),
      },
    });
  },

  /**
   * Deliver pending customer DLR notifications via SMPP deliver_sm or HTTP webhook with bounded retries.
   */
  async processNotificationOutbox(batchSize = 20) {
    const now = new Date();
    const pending = await prisma.dlrNotificationOutbox.findMany({
      where: {
        notificationStatus: "PENDING",
        nextRetryAt: { lte: now },
      },
      orderBy: { nextRetryAt: "asc" },
      take: batchSize,
      include: {
        message: {
          include: {
            customer: { include: { apiConfiguration: true, webhooks: { where: { isActive: true } } } },
          },
        },
      },
    });

    let delivered = 0;
    for (const item of pending) {
      let sent = false;
      let errMessage: string | null = null;

      try {
        if (item.protocol === "SMPP") {
          const { smppService } = await import("../smpp/smpp.service.js");
          sent = await smppService.dispatchDlr({
            messageId: item.message.messageId,
            recipient: item.message.recipient,
            status: mapNormalizedToSmppDlrStatus(
              item.dlrStatus === "DELIVRD"
                ? "DELIVERED"
                : item.dlrStatus === "EXPIRED"
                ? "EXPIRED"
                : item.dlrStatus === "REJECTD"
                ? "REJECTED"
                : "UNDELIVERABLE"
            ),
            submittedAt: item.message.createdAt,
            deliveredAt: item.message.dlrTimestamp || new Date(),
          });
          if (!sent) errMessage = "No active customer SMPP DLR session";
        } else {
          const webhookUrl =
            item.message.customer?.apiConfiguration?.webhookUrl ||
            item.message.customer?.webhooks?.[0]?.url;
          if (webhookUrl) {
            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), 5000);
            const res = await fetch(webhookUrl, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify(item.payload),
              signal: controller.signal,
            });
            clearTimeout(timer);
            sent = res.ok;
            if (!res.ok) errMessage = `Webhook HTTP ${res.status}`;
            await prisma.customerMessage
              .update({
                where: { id: item.customerMessageId },
                data: { webhookStatusCode: res.status },
              })
              .catch(() => {});
          } else {
            // No webhook configured -> mark acknowledged/finalized so it doesn't loop
            sent = true;
          }
        }
      } catch (err: any) {
        errMessage = err?.message || "Notification delivery failed";
      }

      if (sent) {
        await prisma.dlrNotificationOutbox.update({
          where: { id: item.id },
          data: {
            notificationStatus: "ACKNOWLEDGED",
            attemptCount: { increment: 1 },
            sentAt: new Date(),
            acknowledgedAt: new Date(),
            lastError: null,
          },
        });
        await prisma.customerMessage.update({
          where: { id: item.customerMessageId },
          data: {
            webhookSent: true,
            finalDlrSentAt: new Date(),
          },
        });
        delivered++;
      } else {
        const nextCount = item.attemptCount + 1;
        const exhausted = nextCount >= item.maxAttempts;
        const backoffMs = Math.min(300_000, 15_000 * Math.pow(2, nextCount - 1));
        await prisma.dlrNotificationOutbox.update({
          where: { id: item.id },
          data: {
            notificationStatus: exhausted ? "DEAD_LETTER" : "PENDING",
            attemptCount: nextCount,
            nextRetryAt: new Date(Date.now() + backoffMs),
            lastError: errMessage,
          },
        });
      }
    }

    return delivered;
  },

  /**
   * Return complete logical message retry timeline, attempts, DLR events, and outbox status.
   */
  async getMessageTimeline(messageIdOrId: string) {
    const msg = await prisma.customerMessage.findFirst({
      where: { OR: [{ messageId: messageIdOrId }, { id: messageIdOrId }] },
      include: {
        customer: { select: { id: true, displayName: true, companyName: true, customerCode: true, connectionType: true } },
        attempts: {
          orderBy: { attemptNumber: "asc" },
          include: {
            supplier: { select: { id: true, name: true, code: true, protocol: true } },
          },
        },
        dlrEvents: { orderBy: { eventTimestamp: "asc" } },
        retryJobs: { orderBy: { attemptNumber: "asc" } },
        dlrNotifications: { orderBy: { createdAt: "desc" } },
      },
    });

    if (!msg) return null;

    return {
      logicalMessage: {
        id: msg.id,
        messageId: msg.messageId,
        customerId: msg.customerId,
        customerName: msg.customer.companyName || msg.customer.displayName,
        customerCode: msg.customer.customerCode,
        destination: msg.recipient,
        senderId: msg.senderId,
        status: msg.status,
        logicalStatus: msg.logicalStatus || msg.status,
        dlrStatus: msg.dlrStatus,
        currentAttempt: msg.currentAttempt,
        maxAttempts: msg.maxAttempts,
        intelligentRetryEnabled: msg.intelligentRetryEnabled,
        retryDeadline: msg.retryDeadline?.toISOString() || null,
        revenue: Number(msg.rate),
        initialSupplierCost: Number(msg.cost),
        totalSupplierCost: Number(msg.totalSupplierCost || msg.cost),
        retrySupplierCost: Number(msg.retrySupplierCost || 0),
        createdAt: msg.createdAt.toISOString(),
        deliveredAt: msg.deliveredAt?.toISOString() || null,
        finalDlrSentAt: msg.finalDlrSentAt?.toISOString() || null,
      },
      attempts: msg.attempts.map((a) => ({
        ...a,
        cost: Number(a.cost),
        supplierName: a.supplier.name,
        supplierCode: a.supplier.code,
      })),
      dlrEvents: msg.dlrEvents,
      retryJobs: msg.retryJobs,
      notifications: msg.dlrNotifications,
    };
  },
};
