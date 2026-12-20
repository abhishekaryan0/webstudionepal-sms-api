import { prisma } from "../../lib/prisma.js";
import { ApiError } from "../../utils/api-error.js";
import { encryptCredential, decryptCredential, maskSecret } from "../../utils/crypto.js";
import { getSupplierAdapter } from "./adapters/adapter.factory.js";
import { parseListQuery } from "../../common/pagination/pagination.validation.js";
import { buildOrderBy, buildPaginationMeta } from "../../common/pagination/pagination.util.js";
import { buildTextSearchOr } from "../../common/search/search.util.js";
import {
  CreateSupplierInput,
  UpdateSupplierInput,
  ListSuppliersQuery,
} from "./supplier.schema.js";

function extractSupplierCredentials(credentials: any[] = []): {
  username: string;
  password: string;
  apiKey: string;
} {
  let username = "";
  let password = "";
  let apiKey = "";

  for (const cred of credentials) {
    if (!username && cred?.username) username = cred.username;
    if (!password && cred?.encryptedPassword && cred.iv && cred.authTag) {
      try {
        password = decryptCredential(cred.encryptedPassword, cred.iv, cred.authTag);
      } catch {
        // try next credential row
      }
    }
    if (!apiKey && cred?.encryptedApiKey && cred.iv && cred.authTag) {
      try {
        apiKey = decryptCredential(cred.encryptedApiKey, cred.iv, cred.authTag);
      } catch {
        // try next credential row
      }
    }
  }

  return { username, password, apiKey };
}

function serializeSupplier(supplier: any) {
  const creds = supplier.credentials && supplier.credentials[0];
  const balance = supplier.balance ? Number(supplier.balance.balance) : 0;
  const giftBalance = supplier.balance ? Number(supplier.balance.giftBalance) : 0;
  const costPerSms = supplier.routes?.[0]?.costPerSms
    ? Number(supplier.routes[0].costPerSms)
    : Number(supplier.metadata?.costPerSms || 0.0095);
  const lowBalanceThreshold = supplier.balance?.lowBalanceThreshold
    ? Number(supplier.balance.lowBalanceThreshold)
    : 100;

  return {
    id: supplier.id,
    code: supplier.code,
    name: supplier.name,
    companyName: supplier.companyName,
    country: supplier.country,
    supportedDestinations: supplier.supportedDestinations || [],
    protocol: supplier.protocol,
    apiBaseUrl: supplier.apiBaseUrl,
    authType: supplier.authMethod,
    status: supplier.status,
    connectionStatus: supplier.connectionStatus,
    defaultCurrency: supplier.defaultCurrency,
    currency: supplier.defaultCurrency,
    costPerSms,
    lowBalanceThreshold,
    tpsLimit: supplier.tpsLimit,
    dailyMessageLimitMin: supplier.dailyMessageLimitMin ?? null,
    dailyMessageLimit: supplier.dailyMessageLimit ?? null,
    timeoutMs: supplier.timeoutMs,
    retryCount: supplier.retryCount,
    dlrSupported: supplier.dlrSupported,
    balanceMonitoring: supplier.balanceMonitoring,
    currentTps: supplier.currentTps,
    latencyMs: supplier.latencyMs,
    dailyTraffic: Number(supplier.dailyTraffic || 0),
    deliverySuccessRate: supplier.deliverySuccessRate,
    defaultSenderId: supplier.defaultSenderId,
    notes: supplier.notes,
    metadata: supplier.metadata,
    balance,
    giftBalance,
    // Masked credentials (NEVER plain secrets)
    username: creds?.username || null,
    apiKey: creds?.encryptedApiKey ? maskSecret(creds.encryptedApiKey) : null,
    hasPassword: Boolean(creds?.encryptedPassword),
    hasApiKey: Boolean(creds?.encryptedApiKey),
    // Connection & endpoint references
    endpoint: supplier.endpoints?.[0]?.path || supplier.apiBaseUrl || null,
    dlrCallbackUrl: supplier.dlrConfiguration?.callbackUrl || null,
    connections: supplier.connections || [],
    endpoints: supplier.endpoints || [],
    routes: supplier.routes || [],
    createdAt: supplier.createdAt,
    updatedAt: supplier.updatedAt,
  };
}

export async function getTodaySupplierAttemptCounts(
  supplierIds: string[],
): Promise<Map<string, number>> {
  const counts = new Map<string, number>();
  if (supplierIds.length === 0) return counts;

  const startOfToday = new Date();
  startOfToday.setUTCHours(0, 0, 0, 0);

  const grouped = await prisma.supplierAttempt.groupBy({
    by: ["supplierId"],
    where: {
      supplierId: { in: supplierIds },
      status: "SUCCESS",
      createdAt: { gte: startOfToday },
    },
    _count: { _all: true },
  });

  for (const row of grouped) {
    counts.set(row.supplierId, row._count._all);
  }
  return counts;
}

export function resolveDailySupplierCap(
  supplierId: string,
  minLimit?: number | null,
  maxLimit?: number | null,
): number | null {
  if (!maxLimit || maxLimit <= 0) return null;
  if (!minLimit || minLimit <= 0 || minLimit >= maxLimit) return maxLimit;

  // Deterministic per-day cap within [minLimit, maxLimit] so the day's limit stays stable
  const today = new Date().toISOString().slice(0, 10);
  const seed = `${supplierId}:${today}`;
  let hash = 0;
  for (let i = 0; i < seed.length; i++) {
    hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
  }
  const span = maxLimit - minLimit + 1;
  return minLimit + (hash % span);
}

export async function isSupplierWithinDailyLimit(
  supplierId: string,
  dailyMessageLimit?: number | null,
): Promise<boolean> {
  if (!dailyMessageLimit || dailyMessageLimit <= 0) return true;
  const counts = await getTodaySupplierAttemptCounts([supplierId]);
  return (counts.get(supplierId) || 0) < dailyMessageLimit;
}

export const supplierService = {
  /**
   * List suppliers with search, filter, pagination, and KPI aggregation
   */
  async list(query: ListSuppliersQuery) {
    const { page, limit, search, protocol, status, country, sortBy, sortOrder } = query;
    const skip = (page - 1) * limit;

    const where: any = {};

    if (search) {
      where.OR = [
        { name: { contains: search, mode: "insensitive" } },
        { code: { contains: search, mode: "insensitive" } },
        { companyName: { contains: search, mode: "insensitive" } },
        { country: { contains: search, mode: "insensitive" } },
      ];
    }

    if (protocol !== "ALL") {
      where.protocol = protocol;
    }

    if (status !== "ALL") {
      where.status = status;
    }

    if (country) {
      where.country = { contains: country, mode: "insensitive" };
    }

    const orderBy: any = {};
    if (sortBy === "balance") {
      orderBy.balance = { balance: sortOrder };
    } else {
      orderBy[sortBy] = sortOrder;
    }

    const [suppliers, total, allSuppliersForStats] = await Promise.all([
      prisma.supplier.findMany({
        where,
        skip,
        take: limit,
        orderBy,
        include: {
          balance: true,
          credentials: { where: { isActive: true }, take: 1 },
          endpoints: true,
          connections: true,
          routes: true,
          dlrConfiguration: true,
        },
      }),
      prisma.supplier.count({ where }),
      prisma.supplier.findMany({
        select: {
          status: true,
          dailyTraffic: true,
          balance: { select: { balance: true } },
        },
      }),
    ]);

    // Aggregate overall KPI stats
    const totalBalance = allSuppliersForStats.reduce(
      (acc, s) => acc + (s.balance ? Number(s.balance.balance) : 0),
      0
    );
    const totalDailyTraffic = allSuppliersForStats.reduce(
      (acc, s) => acc + Number(s.dailyTraffic || 0),
      0
    );
    const activeCount = allSuppliersForStats.filter((s) => s.status === "ACTIVE").length;

    return {
      items: suppliers.map(serializeSupplier),
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit) || 1,
      },
      stats: {
        totalSuppliers: allSuppliersForStats.length,
        activeSuppliers: activeCount,
        totalBalance,
        totalDailyTraffic,
      },
    };
  },

  /**
   * Get single supplier with all relational associations
   */
  async getById(id: string) {
    const supplier = await prisma.supplier.findFirst({
      where: { OR: [{ id }, { code: id }] },
      include: {
        balance: true,
        credentials: { where: { isActive: true } },
        endpoints: true,
        connections: true,
        routes: true,
        rates: { take: 50 },
        dlrConfiguration: true,
        transactions: { take: 10, orderBy: { createdAt: "desc" } },
      },
    });

    if (!supplier) {
      throw ApiError.notFound("Supplier not found");
    }

    return serializeSupplier(supplier);
  },

  /**
   * Create new supplier with credentials, endpoint, balance & connections
   */
  async create(data: CreateSupplierInput, userId?: string) {
    const code =
      data.code?.trim().toUpperCase() ||
      `SUP-${data.name.replace(/[^a-zA-Z0-9]/g, "").slice(0, 6).toUpperCase()}-${Math.floor(
        10 + Math.random() * 90
      )}`;

    const existing = await prisma.supplier.findUnique({ where: { code } });
    if (existing) {
      throw ApiError.badRequest(`Supplier code ${code} is already in use`);
    }

    // Encrypt secrets at rest
    let encryptedPassData: ReturnType<typeof encryptCredential> | null = null;
    let encryptedKeyData: ReturnType<typeof encryptCredential> | null = null;

    if (data.password) {
      encryptedPassData = encryptCredential(data.password);
    }
    if (data.apiKey) {
      encryptedKeyData = encryptCredential(data.apiKey);
    }

    // Determine host & port from apiBaseUrl
    let host = "localhost";
    let port = data.protocol === "SMPP" ? 2775 : 80;
    if (data.apiBaseUrl) {
      try {
        const parsed = new URL(
          data.apiBaseUrl.startsWith("http") ? data.apiBaseUrl : `http://${data.apiBaseUrl}`
        );
        host = parsed.hostname;
        port = parsed.port ? parseInt(parsed.port, 10) : parsed.protocol === "https:" ? 443 : 80;
      } catch {
        host = data.apiBaseUrl.split(":")[0] || "localhost";
      }
    }

    const created = await prisma.supplier.create({
      data: {
        code,
        name: data.name.trim(),
        companyName: data.companyName?.trim() || null,
        country: data.country.trim(),
        supportedDestinations: data.supportedDestinations || [],
        protocol: data.protocol,
        apiBaseUrl: data.apiBaseUrl?.trim() || null,
        authMethod: data.authType,
        status: data.status,
        defaultCurrency: data.currency,
        tpsLimit: data.tpsLimit,
        dailyMessageLimitMin:
          data.dailyMessageLimitMin && data.dailyMessageLimitMin > 0 ? data.dailyMessageLimitMin : null,
        dailyMessageLimit:
          data.dailyMessageLimit && data.dailyMessageLimit > 0 ? data.dailyMessageLimit : null,
        timeoutMs: data.timeoutMs,
        retryCount: data.retryCount,
        dlrSupported: data.dlrSupported,
        balanceMonitoring: data.balanceMonitoring,
        defaultSenderId: data.defaultSenderId || "WEBSTUDIOSMS",
        notes: data.notes?.trim() || null,
        metadata: data.metadata || {},
        createdById: userId,
        balance: {
          create: {
            balance: data.balance || 0,
            currency: data.currency,
          },
        },
        connections: {
          create: {
            name: `${data.name} Primary Interconnect`,
            protocol: data.protocol,
            host,
            port,
            status: "DISCONNECTED",
          },
        },
        endpoints: {
          create: [
            {
              endpointType: "SEND_SMS",
              name: "Send SMS Dispatch",
              httpMethod: "POST",
              path: data.endpoint || "/sms/send",
              timeoutMs: data.timeoutMs,
            },
            {
              endpointType: "GET_BALANCE",
              name: "Balance Query",
              httpMethod: "GET",
              path: "/getbalance",
              timeoutMs: data.timeoutMs,
            },
          ],
        },
        dlrConfiguration: {
          create: {
            mode: "PUSH",
            callbackUrl: data.dlrCallbackUrl || "https://sms.webstudiosms.com/v1/supplier/dlr",
          },
        },
        credentials: {
          create: {
            authMethod: data.authType,
            username: data.username?.trim() || null,
            encryptedPassword: encryptedPassData?.encrypted || null,
            encryptedApiKey: encryptedKeyData?.encrypted || null,
            iv: encryptedPassData?.iv || encryptedKeyData?.iv || null,
            authTag: encryptedPassData?.authTag || encryptedKeyData?.authTag || null,
            isActive: true,
          },
        },
        routes: {
          create: {
            routeName: `${data.name} Default Route`,
            routeCode: `RT-${code}`,
            prefix: "*",
            priority: 1,
            weight: 100,
            costPerSms: data.costPerSms || 0.01,
            status: "Active",
          },
        },
      },
      include: {
        balance: true,
        credentials: true,
        endpoints: true,
        connections: true,
        routes: true,
        dlrConfiguration: true,
      },
    });

    if (userId) {
      await prisma.auditLog.create({
        data: {
          userId,
          action: "CREATE_SUPPLIER",
          details: `Created upstream carrier supplier ${created.name} (${created.code})`,
        },
      });
    }

    return serializeSupplier(created);
  },

  /**
   * Update supplier details, settings, and credentials
   */
  async update(id: string, data: UpdateSupplierInput, userId?: string) {
    const supplier = await prisma.supplier.findFirst({
      where: { OR: [{ id }, { code: id }] },
      include: { credentials: true, balance: true },
    });

    if (!supplier) {
      throw ApiError.notFound("Supplier not found");
    }

    // Update credentials if password or apiKey provided
    if (data.password || data.apiKey || data.username) {
      const effectiveAuth = data.authType || supplier.authMethod;
      const effectiveApiKey =
        data.apiKey || (effectiveAuth === "API_KEY" && data.password ? data.password : undefined);
      const effectivePassword =
        effectiveAuth === "API_KEY" && !data.apiKey ? undefined : data.password;

      // Update API key on its dedicated credential row (so iv/authTag never clash with password)
      if (effectiveApiKey) {
        const encryptedKeyData = encryptCredential(effectiveApiKey);
        const apiKeyCred =
          supplier.credentials.find((c) => c.encryptedApiKey || c.authMethod === "API_KEY" || c.authMethod === "CUSTOM") ||
          supplier.credentials[0];

        if (apiKeyCred && !apiKeyCred.encryptedPassword) {
          await prisma.supplierCredentials.update({
            where: { id: apiKeyCred.id },
            data: {
              username: data.username !== undefined ? data.username : apiKeyCred.username,
              encryptedApiKey: encryptedKeyData.encrypted,
              iv: encryptedKeyData.iv,
              authTag: encryptedKeyData.authTag,
              authMethod: data.authType || apiKeyCred.authMethod,
              isActive: true,
            },
          });
        } else {
          await prisma.supplierCredentials.create({
            data: {
              supplierId: supplier.id,
              authMethod: data.authType || "API_KEY",
              username: data.username || null,
              encryptedApiKey: encryptedKeyData.encrypted,
              iv: encryptedKeyData.iv,
              authTag: encryptedKeyData.authTag,
              isActive: true,
            },
          });
        }
      }

      // Update password / username on password credential row
      if (effectivePassword || (data.username && !effectiveApiKey)) {
        const encryptedPassData = effectivePassword ? encryptCredential(effectivePassword) : null;
        const passCred =
          supplier.credentials.find((c) => c.encryptedPassword || !c.encryptedApiKey) ||
          supplier.credentials[0];

        if (passCred && (!passCred.encryptedApiKey || !encryptedPassData)) {
          await prisma.supplierCredentials.update({
            where: { id: passCred.id },
            data: {
              username: data.username !== undefined ? data.username : passCred.username,
              ...(encryptedPassData
                ? {
                    encryptedPassword: encryptedPassData.encrypted,
                    iv: encryptedPassData.iv,
                    authTag: encryptedPassData.authTag,
                  }
                : {}),
              authMethod: data.authType || passCred.authMethod,
              isActive: true,
            },
          });
        } else {
          await prisma.supplierCredentials.create({
            data: {
              supplierId: supplier.id,
              authMethod: data.authType || "BASIC",
              username: data.username || null,
              encryptedPassword: encryptedPassData?.encrypted || null,
              iv: encryptedPassData?.iv || null,
              authTag: encryptedPassData?.authTag || null,
              isActive: true,
            },
          });
        }
      }
    }

    // Update balance if provided
    if (data.balance !== undefined && supplier.balance) {
      await prisma.supplierBalance.update({
        where: { id: supplier.balance.id },
        data: { balance: data.balance },
      });
    }

    // Update cost per SMS route if provided
    if (data.costPerSms !== undefined) {
      const existingRoute = await prisma.supplierRoute.findFirst({
        where: { supplierId: supplier.id },
      });
      if (existingRoute) {
        await prisma.supplierRoute.update({
          where: { id: existingRoute.id },
          data: { costPerSms: data.costPerSms },
        });
      } else {
        await prisma.supplierRoute.create({
          data: {
            supplierId: supplier.id,
            routeName: `${supplier.name} Default Route`,
            routeCode: `RT-${supplier.code}`,
            prefix: "*",
            priority: 1,
            weight: 100,
            costPerSms: data.costPerSms,
            status: "Active",
          },
        });
      }
    }

    const updated = await prisma.supplier.update({
      where: { id: supplier.id },
      data: {
        name: data.name !== undefined ? data.name.trim() : undefined,
        companyName: data.companyName !== undefined ? data.companyName?.trim() || null : undefined,
        country: data.country !== undefined ? data.country.trim() : undefined,
        protocol: data.protocol !== undefined ? data.protocol : undefined,
        apiBaseUrl: data.apiBaseUrl !== undefined ? data.apiBaseUrl?.trim() || null : undefined,
        authMethod: data.authType !== undefined ? data.authType : undefined,
        status: data.status !== undefined ? data.status : undefined,
        defaultCurrency: data.currency !== undefined ? data.currency : undefined,
        tpsLimit: data.tpsLimit !== undefined ? data.tpsLimit : undefined,
        dailyMessageLimitMin:
          data.dailyMessageLimitMin !== undefined
            ? data.dailyMessageLimitMin && data.dailyMessageLimitMin > 0
              ? data.dailyMessageLimitMin
              : null
            : undefined,
        dailyMessageLimit:
          data.dailyMessageLimit !== undefined
            ? data.dailyMessageLimit && data.dailyMessageLimit > 0
              ? data.dailyMessageLimit
              : null
            : undefined,
        timeoutMs: data.timeoutMs !== undefined ? data.timeoutMs : undefined,
        retryCount: data.retryCount !== undefined ? data.retryCount : undefined,
        dlrSupported: data.dlrSupported !== undefined ? data.dlrSupported : undefined,
        balanceMonitoring:
          data.balanceMonitoring !== undefined ? data.balanceMonitoring : undefined,
        defaultSenderId:
          data.defaultSenderId !== undefined ? data.defaultSenderId : undefined,
        notes: data.notes !== undefined ? data.notes?.trim() || null : undefined,
        metadata: data.metadata !== undefined ? data.metadata : undefined,
        updatedById: userId,
      },
      include: {
        balance: true,
        credentials: { where: { isActive: true } },
        endpoints: true,
        connections: true,
        routes: true,
        dlrConfiguration: true,
      },
    });

    if (userId) {
      await prisma.auditLog.create({
        data: {
          userId,
          action: "UPDATE_SUPPLIER",
          details: `Updated supplier ${updated.name} (${updated.code})`,
        },
      });
    }

    return serializeSupplier(updated);
  },

  /**
   * Toggle supplier status (ACTIVE, INACTIVE, SUSPENDED, MAINTENANCE)
   */
  async toggleStatus(id: string, status: any, userId?: string) {
    const supplier = await prisma.supplier.findFirst({
      where: { OR: [{ id }, { code: id }] },
    });

    if (!supplier) {
      throw ApiError.notFound("Supplier not found");
    }

    const updated = await prisma.supplier.update({
      where: { id: supplier.id },
      data: { status, updatedById: userId },
      include: {
        balance: true,
        credentials: { where: { isActive: true } },
        endpoints: true,
        connections: true,
      },
    });

    if (userId) {
      await prisma.auditLog.create({
        data: {
          userId,
          action: "TOGGLE_SUPPLIER_STATUS",
          details: `Changed supplier ${supplier.name} status to ${status}`,
        },
      });
    }

    return serializeSupplier(updated);
  },

  /**
   * Safe deletion of supplier
   */
  async delete(id: string, userId?: string) {
    const supplier = await prisma.supplier.findFirst({
      where: { OR: [{ id }, { code: id }] },
    });

    if (!supplier) {
      throw ApiError.notFound("Supplier not found");
    }

    await prisma.supplier.delete({ where: { id: supplier.id } });

    if (userId) {
      await prisma.auditLog.create({
        data: {
          userId,
          action: "DELETE_SUPPLIER",
          details: `Deleted supplier ${supplier.name} (${supplier.code})`,
        },
      });
    }

    return { deleted: true, id: supplier.id, code: supplier.code, name: supplier.name };
  },

  /**
   * Test live heartbeat/connection to upstream supplier using dedicated adapter
   */
  async testConnection(id: string, userId?: string) {
    const supplier = await prisma.supplier.findFirst({
      where: { OR: [{ id }, { code: id }] },
      include: { credentials: { where: { isActive: true } }, connections: true },
    });

    if (!supplier) {
      throw ApiError.notFound("Supplier not found");
    }

    const { username, password, apiKey } = extractSupplierCredentials(supplier.credentials);

    const baseUrl = supplier.apiBaseUrl || "http://localhost:20003";
    const adapter = getSupplierAdapter(supplier.code, supplier.metadata);

    // Perform live connection test against actual documented API
    const result = await adapter.testConnection(baseUrl, {
      username,
      password,
      apiKey,
    });

    // Update supplier connection status and latency
    await prisma.supplier.update({
      where: { id: supplier.id },
      data: {
        connectionStatus: result.status,
        latencyMs: result.latencyMs,
      },
    });

    // Update connection record
    if (supplier.connections[0]) {
      await prisma.supplierConnection.update({
        where: { id: supplier.connections[0].id },
        data: {
          status: result.status,
          latencyMs: result.latencyMs,
          lastPingAt: new Date(),
        },
      });
    }

    // Record health log
    await prisma.supplierHealthLog.create({
      data: {
        supplierId: supplier.id,
        status: result.status,
        latencyMs: result.latencyMs,
        httpStatus: result.statusCode,
        errorMessage: result.success ? null : result.message,
      },
    });

    // Record request/response logs
    const reqLog = await prisma.supplierRequestLog.create({
      data: {
        supplierId: supplier.id,
        endpoint: `${baseUrl}/test-connection`,
        method: "GET",
        action: "TEST_CONNECTION",
        requestPayload: { account: username || "anonymous" },
      },
    });

    await prisma.supplierResponseLog.create({
      data: {
        supplierId: supplier.id,
        requestLogId: reqLog.id,
        statusCode: result.statusCode,
        latencyMs: result.latencyMs,
        isSuccess: result.success,
        errorMessage: result.success ? null : result.message,
        responsePayload: result.details || {},
      },
    });

    if (userId) {
      await prisma.auditLog.create({
        data: {
          userId,
          action: "TEST_SUPPLIER_CONNECTION",
          details: `Heartbeat ping to ${supplier.name}: ${result.status} (${result.latencyMs}ms)`,
        },
      });
    }

    return {
      supplierId: supplier.id,
      supplierName: supplier.name,
      ...result,
    };
  },

  /**
   * Fetch balance from upstream supplier using adapter and sync with database
   */
  async getBalance(id: string) {
    const supplier = await prisma.supplier.findFirst({
      where: { OR: [{ id }, { code: id }] },
      include: { credentials: { where: { isActive: true } }, balance: true },
    });

    if (!supplier) {
      throw ApiError.notFound("Supplier not found");
    }

    const { username, password, apiKey } = extractSupplierCredentials(supplier.credentials);

    const adapter = getSupplierAdapter(supplier.code, supplier.metadata);
    const balanceResult = await adapter.getBalance(supplier.apiBaseUrl || "http://localhost:20003", {
      username,
      password,
      apiKey,
    });

    if (balanceResult.success && supplier.balance) {
      await prisma.supplierBalance.update({
        where: { id: supplier.balance.id },
        data: {
          balance: balanceResult.balance,
          giftBalance: balanceResult.giftBalance || 0,
          lastCheckedAt: new Date(),
          lastSyncStatus: "SUCCESS",
        },
      });
    }

    return {
      supplierId: supplier.id,
      supplierName: supplier.name,
      balance: balanceResult.success
        ? balanceResult.balance
        : supplier.balance
        ? Number(supplier.balance.balance)
        : 0,
      giftBalance: balanceResult.giftBalance || 0,
      currency: supplier.defaultCurrency,
      isLiveSynced: balanceResult.success,
      error: balanceResult.error || null,
    };
  },

  /**
   * Get logs (request/response logs and health logs) for a supplier
   */
  async getLogs(id: string, limit = 20) {
    const supplier = await prisma.supplier.findFirst({
      where: { OR: [{ id }, { code: id }] },
    });

    if (!supplier) {
      throw ApiError.notFound("Supplier not found");
    }

    const [requestLogs, healthLogs] = await Promise.all([
      prisma.supplierRequestLog.findMany({
        where: { supplierId: supplier.id },
        take: limit,
        orderBy: { createdAt: "desc" },
        include: { responses: true },
      }),
      prisma.supplierHealthLog.findMany({
        where: { supplierId: supplier.id },
        take: limit,
        orderBy: { checkedAt: "desc" },
      }),
    ]);

    return {
      supplierId: supplier.id,
      requestLogs,
      healthLogs,
    };
  },

  /**
   * List all configured supplier buy rates / route costs across all upstream carriers
   */
  async listAllRates(rawQuery: Record<string, unknown> = {}) {
    const parsed = parseListQuery(rawQuery, {
      defaultLimit: 25,
      defaultSortBy: "updatedAt",
      defaultSortOrder: "desc",
      allowedSortFields: ["updatedAt", "country", "prefix", "rate", "currency"],
    });

    const rateWhere: any = {};
    if (typeof rawQuery.supplierId === "string" && rawQuery.supplierId.trim()) {
      rateWhere.supplierId = rawQuery.supplierId.trim();
    }
    if (typeof rawQuery.country === "string" && rawQuery.country.trim() && rawQuery.country !== "ALL") {
      rateWhere.country = { contains: rawQuery.country.trim(), mode: "insensitive" };
    }
    const rateSearchOr = buildTextSearchOr(parsed.search, [
      "country",
      "prefix",
      "operator",
      "currency",
      "supplier.name",
      "supplier.code",
    ]);
    if (rateSearchOr) rateWhere.OR = rateSearchOr;

    const [supplierRates, totalRates, supplierRoutes] = await Promise.all([
      prisma.supplierRate.findMany({
        where: rateWhere,
        skip: parsed.skip,
        take: parsed.take,
        include: {
          supplier: {
            select: {
              id: true,
              code: true,
              name: true,
              country: true,
              defaultCurrency: true,
              protocol: true,
            },
          },
        },
        orderBy: buildOrderBy(parsed.sortBy, parsed.sortOrder),
      }),
      prisma.supplierRate.count({ where: rateWhere }),
      parsed.page === 1
        ? prisma.supplierRoute.findMany({
            where: {
              ...(typeof rawQuery.supplierId === "string" && rawQuery.supplierId.trim()
                ? { supplierId: rawQuery.supplierId.trim() }
                : {}),
              ...(parsed.search
                ? {
                    OR: buildTextSearchOr(parsed.search, [
                      "routeName",
                      "prefix",
                      "supplier.name",
                      "supplier.country",
                    ]),
                  }
                : {}),
            },
            take: parsed.take,
            include: {
              supplier: {
                select: {
                  id: true,
                  code: true,
                  name: true,
                  country: true,
                  defaultCurrency: true,
                  protocol: true,
                },
              },
            },
            orderBy: { updatedAt: "desc" },
          })
        : Promise.resolve([]),
    ]);

    const items: any[] = [];

    for (const r of supplierRates) {
      items.push({
        id: r.id,
        supplierId: r.supplierId,
        supplierName: r.supplier.name,
        supplierCode: r.supplier.code,
        country: r.country,
        operator: r.operator || "All Networks",
        prefix: r.prefix,
        costPerSms: Number(r.rate),
        currency: r.currency || r.supplier.defaultCurrency || "USD",
        trafficType: "Wholesale Direct",
        effectiveFrom: r.effectiveFrom,
        updatedAt: r.updatedAt,
      });
    }

    for (const rt of supplierRoutes) {
      const alreadyAdded = items.some(
        (i) => i.supplierId === rt.supplierId && i.prefix === rt.prefix
      );
      if (!alreadyAdded) {
        items.push({
          id: rt.id,
          supplierId: rt.supplierId,
          supplierName: rt.supplier.name,
          supplierCode: rt.supplier.code,
          country: rt.supplier.country,
          operator: rt.routeName || "Standard Route",
          prefix: rt.prefix,
          costPerSms: Number(rt.costPerSms),
          currency: rt.supplier.defaultCurrency || "USD",
          trafficType: "Direct Transit",
          effectiveFrom: rt.createdAt,
          updatedAt: rt.updatedAt,
        });
      }
    }

    return {
      items: items.slice(0, parsed.limit),
      pagination: buildPaginationMeta(parsed.page, parsed.limit, Math.max(totalRates, items.length)),
    };
  },
};
