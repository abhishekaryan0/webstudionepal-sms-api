import { prisma } from "../../lib/prisma.js";
import { parseListQuery } from "../../common/pagination/pagination.validation.js";
import { buildOrderBy, buildPaginationMeta } from "../../common/pagination/pagination.util.js";
import { buildTextSearchOr } from "../../common/search/search.util.js";
import { ApiError } from "../../utils/api-error.js";

export const failoverService = {
  async getDefaultPolicy() {
    let policy = await prisma.failoverPolicy.findFirst({
      where: { isDefault: true },
    });

    if (!policy) {
      policy = await prisma.failoverPolicy.create({
        data: {
          name: "Standard Wholesale Circuit Breaker & Failover Policy",
          enabled: true,
          maxAttempts: 3,
          connectionTimeoutMs: 3500,
          responseTimeoutMs: 5000,
          retryableErrorCodes: "TIMEOUT,NETWORK_ERROR,HTTP_500,HTTP_502,HTTP_503,HTTP_504,ESME_RSYSERR,ESME_RTHROTTLED",
          nonRetryableErrorCodes: "INVALID_DESTINATION,REJECTED_SENDER,INSUFFICIENT_FUNDS,HTTP_400,HTTP_401,ESME_RINVDSTADR",
          failoverCooldownSec: 30,
          maxFailoverDepth: 3,
          isDefault: true,
        },
      });
    }

    return policy;
  },

  async getPolicies() {
    await this.getDefaultPolicy();
    return prisma.failoverPolicy.findMany({
      orderBy: { createdAt: "desc" },
    });
  },

  async updatePolicy(id: string, data: {
    enabled?: boolean;
    maxAttempts?: number;
    connectionTimeoutMs?: number;
    responseTimeoutMs?: number;
    retryableErrorCodes?: string;
    nonRetryableErrorCodes?: string;
    failoverCooldownSec?: number;
    maxFailoverDepth?: number;
  }) {
    const existing = await prisma.failoverPolicy.findUnique({ where: { id } });
    if (!existing) {
      throw ApiError.notFound("Failover policy not found");
    }

    return prisma.failoverPolicy.update({
      where: { id },
      data: {
        ...(data.enabled !== undefined ? { enabled: data.enabled } : {}),
        ...(data.maxAttempts !== undefined ? { maxAttempts: data.maxAttempts } : {}),
        ...(data.connectionTimeoutMs !== undefined ? { connectionTimeoutMs: data.connectionTimeoutMs } : {}),
        ...(data.responseTimeoutMs !== undefined ? { responseTimeoutMs: data.responseTimeoutMs } : {}),
        ...(data.retryableErrorCodes !== undefined ? { retryableErrorCodes: data.retryableErrorCodes } : {}),
        ...(data.nonRetryableErrorCodes !== undefined ? { nonRetryableErrorCodes: data.nonRetryableErrorCodes } : {}),
        ...(data.failoverCooldownSec !== undefined ? { failoverCooldownSec: data.failoverCooldownSec } : {}),
        ...(data.maxFailoverDepth !== undefined ? { maxFailoverDepth: data.maxFailoverDepth } : {}),
      },
    });
  },

  isRetryable(errorCode: string | number, policy?: any): boolean {
    const codeStr = String(errorCode).toUpperCase();
    const retryableList = (policy?.retryableErrorCodes || "TIMEOUT,NETWORK_ERROR,HTTP_500,HTTP_502,HTTP_503,HTTP_504,ESME_RSYSERR")
      .split(",")
      .map((s: string) => s.trim().toUpperCase());

    const nonRetryableList = (policy?.nonRetryableErrorCodes || "INVALID_DESTINATION,REJECTED_SENDER,INSUFFICIENT_FUNDS,HTTP_400,HTTP_401")
      .split(",")
      .map((s: string) => s.trim().toUpperCase());

    if (nonRetryableList.includes(codeStr)) return false;
    return retryableList.includes(codeStr) || codeStr.includes("50") || codeStr.includes("TIMEOUT");
  },

  async getFailoverEvents(rawQuery: Record<string, unknown> = {}) {
    const parsed = parseListQuery(rawQuery, {
      defaultLimit: 25,
      defaultSortBy: "createdAt",
      defaultSortOrder: "desc",
      allowedSortFields: ["createdAt", "attemptNumber", "status", "latencyMs"],
    });

    const where: any = { attemptNumber: { gt: 1 } };
    const searchOr = buildTextSearchOr(parsed.search, [
      "errorMessage",
      "supplier.name",
      "supplier.code",
      "message.messageId",
      "message.customer.displayName",
      "message.customer.companyName",
    ]);
    if (searchOr) where.OR = searchOr;

    const [attempts, totalRecords] = await Promise.all([
      prisma.supplierAttempt.findMany({
        where,
        skip: parsed.skip,
        take: parsed.take,
        orderBy: buildOrderBy(parsed.sortBy, parsed.sortOrder),
        include: {
          message: {
            include: { customer: true },
          },
          supplier: true,
        },
      }),
      prisma.supplierAttempt.count({ where }),
    ]);

    const items = attempts.map((att) => ({
      id: att.id,
      timestamp: att.createdAt.toISOString(),
      internalMessageId: att.message.messageId,
      customerName: att.message.customer.companyName || att.message.customer.displayName,
      attemptNumber: att.attemptNumber,
      supplierName: att.supplier.name,
      supplierCode: att.supplier.code,
      status: att.status,
      statusCode: att.statusCode,
      latencyMs: att.latencyMs,
      errorMessage: att.errorMessage || "Standby route triggered",
    }));

    return {
      items,
      pagination: buildPaginationMeta(parsed.page, parsed.limit, totalRecords),
    };
  },
};
