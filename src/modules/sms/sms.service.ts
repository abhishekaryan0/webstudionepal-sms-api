import crypto from "crypto";
import { prisma } from "../../lib/prisma.js";
import { ApiError } from "../../utils/api-error.js";
import { decryptCredential } from "../../utils/crypto.js";
import { logger } from "../../utils/logger.js";
import { getSupplierAdapter, isBulkSmsBdSupplier } from "../supplier/adapters/adapter.factory.js";
import { getTodaySupplierAttemptCounts, resolveDailySupplierCap } from "../supplier/supplier.service.js";
import { senderSelectionEngine } from "../sender-id/sender-id-selection.engine.js";
import { senderIdService } from "../sender-id/sender-id.service.js";
import { destinationResolverService } from "../switching/destination-resolver.service.js";
import {
  routingEngineService,
  NetworkMetadataSource,
  NetworkMetadataStatus,
} from "../switching/routing-engine.service.js";
import { dlrPolicyService } from "../dlr-retry/dlr-policy.service.js";
import { dlrRetryEngine } from "../dlr-retry/dlr-retry.engine.js";

interface SendSmsRequest {
  to: string;
  sender?: string;
  message: string;
  messageCategory?: any;
  networkMetadata?: {
    mcc?: string | null;
    mnc?: string | null;
    operatorName?: string | null;
    metadataSource?: NetworkMetadataSource;
    metadataStatus?: NetworkMetadataStatus;
  };
}

export const smsService = {
  /**
   * Process customer SMS submission, route to upstream carrier, reserve wallet balance
   */
  async sendSms(customer: any, payload: SendSmsRequest, clientIp = "127.0.0.1") {
    const startTime = Date.now();
    const cleanTo = payload.to.trim().replace(/[^0-9]/g, "");
    const cleanMessage = payload.message.trim();
    const originalSender = (payload.sender || customer.displayName || "WEBSTUDIOSMS").trim().slice(0, 16);
    let selectedSenderString: string | null = null;
    let selectedSenderRecordId: string | null = null;
    let effectiveSender = originalSender;

    try {
      const selection = await senderSelectionEngine.selectSenderId({
        customerId: customer.id,
        destinationNumber: cleanTo,
        messageCategory: payload.messageCategory || "OTHER",
        requestedSenderId: payload.sender ? payload.sender.trim() : undefined,
        isProduction: false,
      });

      effectiveSender = selection.selectedSenderId;
      selectedSenderString = selection.selectedSenderId;
      selectedSenderRecordId = selection.senderIdRecord.id;
    } catch (err: any) {
      if (payload.sender && err.statusCode === 400) {
        throw err;
      }
    }

    if (!cleanTo || cleanTo.length < 8) {
      throw ApiError.badRequest("Invalid destination phone number ('to')");
    }
    if (!cleanMessage) {
      throw ApiError.badRequest("Message content cannot be empty");
    }

    // 1. Calculate SMS segment count
    const isUnicode = /[^\u0000-\u007F]/.test(cleanMessage);
    const segmentLength = isUnicode ? 70 : 160;
    const smsCount = Math.ceil(cleanMessage.length / segmentLength) || 1;

    // 2. Identify destination prefix & calculate rate
    let matchedPrefix = "DEFAULT";
    if (cleanTo.startsWith("880")) matchedPrefix = "880";
    else if (cleanTo.startsWith("977")) matchedPrefix = "977";
    else if (cleanTo.startsWith("91")) matchedPrefix = "91";
    else if (cleanTo.startsWith("1")) matchedPrefix = "1";

    // Find custom rate for customer if configured, else default rate
    const customRate = await prisma.customerRate.findFirst({
      where: {
        customerId: customer.id,
        prefix: matchedPrefix,
      },
    });

    const ratePerSms = customRate ? Number(customRate.rate) : matchedPrefix === "880" ? 0.35 : 0.01;
    const totalCharge = ratePerSms * smsCount;

    // 3. Check wallet balance & credit limit
    const wallet = await prisma.customerWallet.findUnique({
      where: { customerId: customer.id },
    });

    const currentBalance = wallet ? Number(wallet.balance) : 0;
    const creditLimit = Number(customer.creditLimit || 0);
    const availableFunds = currentBalance + creditLimit;

    // Only reject if both balance and credit limit are zero and charging is required
    if (totalCharge > 0 && availableFunds < totalCharge && availableFunds <= 0 && creditLimit <= 0) {
      // If customer has 0 funds and 0 credit limit
      throw ApiError.badRequest(
        `Insufficient wallet balance or credit limit. Required: ${totalCharge} ${customer.billingCurrency}, Available: ${availableFunds} ${customer.billingCurrency}`
      );
    }

    // 4. Generate unique internal message ID
    const messageId = `WS-MSG-${Date.now().toString(36).toUpperCase()}-${crypto
      .randomBytes(4)
      .toString("hex")
      .toUpperCase()}`;

    // 5. Destination Resolution & Switching Route Selection
    const destResolution = await destinationResolverService.resolve(cleanTo);
    const routeSim = await routingEngineService.simulate({
      messageId,
      destinationNumber: cleanTo,
      customerId: customer.id,
      senderId: effectiveSender,
      messageCategory: payload.messageCategory || "OTHER",
      mcc: payload.networkMetadata?.mcc ?? null,
      mnc: payload.networkMetadata?.mnc ?? null,
      operatorName: payload.networkMetadata?.operatorName ?? null,
      metadataSource:
        payload.networkMetadata?.metadataSource ?? (destResolution.prefixMatched ? "PREFIX_ESTIMATE" : "NONE"),
      metadataStatus: payload.networkMetadata?.metadataStatus ?? "PREFIX_ESTIMATE",
    });

    const suppliers = await prisma.supplier.findMany({
      where: { status: "ACTIVE" },
      include: {
        endpoints: true,
        credentials: { where: { isActive: true } },
      },
    });

    const limitedSupplierIds = suppliers
      .filter((s) => s.dailyMessageLimit && s.dailyMessageLimit > 0)
      .map((s) => s.id);
    const todayAttemptCounts = await getTodaySupplierAttemptCounts(limitedSupplierIds);
    const eligibleSuppliers = suppliers.filter((s) => {
      const cap = resolveDailySupplierCap(s.id, s.dailyMessageLimitMin, s.dailyMessageLimit);
      return cap === null || (todayAttemptCounts.get(s.id) || 0) < cap;
    });

    if (suppliers.length > 0 && eligibleSuppliers.length === 0) {
      throw ApiError.tooManyRequests("Daily SMS limit reached for all active suppliers");
    }

    // Select supplier via routing engine decision or destination fallback
    let selectedSupplier = eligibleSuppliers.find((s) => s.id === routeSim.selectedSupplier?.supplierId);
    if (!selectedSupplier) {
      selectedSupplier = eligibleSuppliers.find((s) =>
        s.supportedDestinations.some((d) => cleanTo.startsWith(d.replace("*", "")))
      );
    }
    if (!selectedSupplier && eligibleSuppliers.length > 0) {
      selectedSupplier = eligibleSuppliers[0]; // Fallback to first available active supplier within daily limit
    }

    // Resolve customer intelligent retry enrollment & policy (non-enrolled customers stay on standard flow)
    const retryPolicy = await dlrPolicyService.resolveEffectivePolicy(
      customer.id,
      (destResolution as any).mobileCountryId || null,
      (destResolution as any).mobileNetworkId || null
    );

    let supplierMessageId: string | null = null;
    let messageStatus: "ACCEPTED" | "SUBMITTED" | "DELIVERED" | "FAILED" = "ACCEPTED";
    let supplierStatus = "QUEUED";
    let dlrStatus: string | null = null;
    let dlrTimestamp: Date | null = null;
    let supplierAttemptStatus = "SUCCESS";
    let dispatchLatencyMs = 0;
    let dispatchErrorMessage: string | null = null;
    let supplierStatusCode: number | null = null;

    // 6. Dispatch to upstream carrier adapter if available
    let supplierFacingSender = effectiveSender;
    if (selectedSupplier?.defaultSenderId) {
      supplierFacingSender = selectedSupplier.defaultSenderId;
    }

    if (selectedSupplier && selectedSupplier.apiBaseUrl) {
      const adapter = getSupplierAdapter(selectedSupplier.code, selectedSupplier.metadata);
      let username: string | undefined = undefined;
      let apiKey: string | undefined = undefined;
      let password: string | undefined = undefined;

      for (const cred of selectedSupplier.credentials || []) {
        if (!username && cred?.username) username = cred.username;
        if (!apiKey && cred?.encryptedApiKey) {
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
        if (!password && cred?.encryptedPassword) {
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

      const credentials = {
        username,
        apiKey,
        password,
      };

      const dispatchStart = Date.now();
      try {
        const dispatchRes = await adapter.sendSms(selectedSupplier.apiBaseUrl, credentials, {
          to: cleanTo,
          content: cleanMessage,
          senderId: supplierFacingSender,
          templateId: (selectedSupplier.metadata as any)?.authTemplateId,
        });

        dispatchLatencyMs = Date.now() - dispatchStart;
        if (dispatchRes.success) {
          const isBulkSmsBd = isBulkSmsBdSupplier(
            selectedSupplier.code,
            selectedSupplier.metadata,
            selectedSupplier.name
          );
          messageStatus = isBulkSmsBd ? "DELIVERED" : "SUBMITTED";
          supplierMessageId = dispatchRes.supplierMessageId || `SUP-${Date.now()}`;
          supplierStatus = isBulkSmsBd ? "DELIVRD" : "SUBMITTED_TO_CARRIER";
          if (isBulkSmsBd) {
            dlrStatus = "DELIVRD";
            dlrTimestamp = new Date();
          }
          supplierStatusCode = 200;
        } else {
          supplierAttemptStatus = "FAILED";
          supplierStatusCode = dispatchRes.statusCode || 502;
          dispatchErrorMessage = dispatchRes.errorMessage || "Carrier rejected submission";
          supplierStatus = `REJECTED (${dispatchErrorMessage.slice(0, 100)})`;
        }
      } catch (err: any) {
        dispatchLatencyMs = Date.now() - dispatchStart;
        supplierAttemptStatus = "TIMEOUT";
        supplierStatusCode = 504;
        dispatchErrorMessage = err.message || "Upstream connection error";
        logger.error("SMS", `Upstream supplier dispatch error (${selectedSupplier.name})`, {
          error: err.message,
        });
      }
    }

    // 7. Store message, attempts, and deduct balance atomically
    await prisma.$transaction(async (tx) => {
      // Create message record
      const createdMessage = await tx.customerMessage.create({
        data: {
          customerId: customer.id,
          messageId,
          recipient: cleanTo,
          senderId: supplierFacingSender,
          originalSenderId: originalSender,
          selectedSenderId: selectedSenderString || effectiveSender,
          senderIdRecordId: selectedSenderRecordId,
          content: cleanMessage,
          smsCount,
          encoding: isUnicode ? "UNICODE" : "GSM",
          status: messageStatus,
          rate: totalCharge,
          cost: selectedSupplier ? 0.005 : 0.0,
          supplierId: selectedSupplier?.id || null,
          supplierMessageId,
          supplierStatus,
          dlrStatus,
          dlrTimestamp,
          routeId: routeSim.selectedRule?.id || null,
          routeGroupId: routeSim.selectedRouteGroup?.id || null,
          mcc: destResolution.mcc,
          mnc: destResolution.mnc || null,
          operatorName: destResolution.operatorName || null,
          countryIso: destResolution.countryName || null,
          intelligentRetryEnabled: retryPolicy.enrolled,
          logicalStatus: retryPolicy.enrolled
            ? messageStatus === "DELIVERED"
              ? "DELIVERED"
              : supplierAttemptStatus === "TIMEOUT"
              ? "SUBMISSION_UNKNOWN"
              : supplierAttemptStatus === "FAILED"
              ? "FAILED_ATTEMPT"
              : "ENROUTE"
            : null,
          currentAttempt: 1,
          maxAttempts: retryPolicy.enrolled ? retryPolicy.maxAttempts : 1,
          retryDeadline: retryPolicy.enrolled
            ? new Date(Date.now() + retryPolicy.messageValiditySeconds * 1000)
            : null,
          totalSupplierCost: selectedSupplier ? 0.005 : 0.0,
          mobileCountryId: (destResolution as any).mobileCountryId || null,
          mobileNetworkId: (destResolution as any).mobileNetworkId || null,
        },
      });

      // If supplier was attempted, record in SupplierAttempt
      if (selectedSupplier) {
        await tx.supplierAttempt.create({
          data: {
            messageId: createdMessage.id,
            supplierId: selectedSupplier.id,
            routeId: routeSim.selectedRule?.id || null,
            routeGroupId: routeSim.selectedRouteGroup?.id || null,
            attemptNumber: 1,
            requestPayload: JSON.stringify({
              to: cleanTo,
              sender: supplierFacingSender,
              segments: smsCount,
            }),
            responsePayload: supplierMessageId ? JSON.stringify({ supplierMessageId, status: supplierStatus }) : undefined,
            statusCode: supplierStatusCode || (messageStatus === "SUBMITTED" ? 200 : 400),
            status: supplierAttemptStatus,
            submissionStatus:
              supplierAttemptStatus === "SUCCESS"
                ? "ACCEPTED"
                : supplierAttemptStatus === "TIMEOUT"
                ? "SUBMISSION_UNKNOWN"
                : "REJECTED",
            deliveryStatus:
              messageStatus === "DELIVERED"
                ? "DELIVERED"
                : supplierAttemptStatus === "TIMEOUT"
                ? "SUBMISSION_UNKNOWN"
                : supplierAttemptStatus === "FAILED"
                ? "REJECTED"
                : "ENROUTE",
            rawProviderStatus: supplierStatus,
            supplierMessageId,
            latencyMs: dispatchLatencyMs || 38,
            cost: selectedSupplier ? 0.005 : 0.0,
            errorMessage: dispatchErrorMessage,
          },
        });
      }

      // Deduct from wallet if wallet exists and balance was charged
      if (wallet && totalCharge > 0 && currentBalance >= totalCharge) {
        const newBalance = currentBalance - totalCharge;
        await tx.customerWallet.update({
          where: { id: wallet.id },
          data: { balance: newBalance },
        });

        await tx.customerWalletTransaction.create({
          data: {
            customerId: customer.id,
            walletId: wallet.id,
            type: "SMS_DEDUCTION",
            amount: totalCharge,
            currency: wallet.currency,
            balanceBefore: currentBalance,
            balanceAfter: newBalance,
            referenceId: messageId,
            description: `SMS dispatch to ${cleanTo} (${smsCount} segment)`,
          },
        });
      }
    });

    // Record Sender ID Usage asynchronously
    if (selectedSenderRecordId) {
      senderIdService
        .recordUsage(
          selectedSenderRecordId,
          customer.id,
          selectedSupplier?.id || null,
          messageStatus === "SUBMITTED" ? "SUBMITTED" : "ACCEPTED"
        )
        .catch((e) => logger.warn("SMS", "Failed to record sender ID usage", { error: e?.message }));
    }

    const latencyMs = Date.now() - startTime;

    // 8. Log API Request Log
    prisma.customerApiRequestLog
      .create({
        data: {
          customerId: customer.id,
          endpoint: "/api/v1/sms/send",
          method: "POST",
          statusCode: 200,
          ipAddress: clientIp,
          latencyMs,
          messageId,
          payloadSummary: {
            to: cleanTo,
            sender: supplierFacingSender,
            segments: smsCount,
          },
        },
      })
      .catch(() => {});

    if (retryPolicy.enrolled && selectedSupplier) {
      if (messageStatus === "DELIVERED") {
        await dlrRetryEngine
          .ingestSupplierDlr({
            supplierId: selectedSupplier.id,
            messageId,
            supplierMessageId,
            rawStatus: "DELIVRD",
            rawPayload: { status: "DELIVRD", source: "INLINE_HTTP_ACCEPTANCE" },
          })
          .catch(() => {});
      } else if (supplierAttemptStatus === "TIMEOUT") {
        await dlrRetryEngine
          .ingestSupplierDlr({
            supplierId: selectedSupplier.id,
            messageId,
            rawStatus: "SUBMISSION_UNKNOWN",
            rawErrorCode: "TIMEOUT",
            isSubmissionTimeout: true,
            rawPayload: { error: dispatchErrorMessage },
          })
          .catch(() => {});
      } else if (supplierAttemptStatus === "FAILED") {
        await dlrRetryEngine
          .ingestSupplierDlr({
            supplierId: selectedSupplier.id,
            messageId,
            rawStatus: "REJECTED_BY_CARRIER",
            rawErrorCode: `HTTP_${supplierStatusCode || 502}`,
            rawPayload: { error: dispatchErrorMessage },
          })
          .catch(() => {});
      }
    }

    return {
      success: true,
      message_id: messageId,
      status: messageStatus === "SUBMITTED" ? "accepted" : "accepted",
      sms_count: smsCount,
      recipient: cleanTo,
    };
  },

  /**
   * Get message delivery status by internal message ID
   */
  async getMessageStatus(customer: any, messageId: string) {
    const msg = await prisma.customerMessage.findFirst({
      where: {
        messageId,
        customerId: customer.id, // Strictly isolate across customers
      },
    });

    if (!msg) {
      throw ApiError.notFound(`Message ${messageId} not found`);
    }

    return {
      message_id: msg.messageId,
      recipient: msg.recipient,
      sender: msg.senderId,
      status: msg.status.toLowerCase(),
      sms_count: msg.smsCount,
      rate: Number(msg.rate),
      created_at: msg.createdAt,
      delivered_at: msg.dlrTimestamp || (msg.status === "DELIVERED" ? msg.updatedAt : null),
      dlr_status: msg.dlrStatus || null,
    };
  },
};
