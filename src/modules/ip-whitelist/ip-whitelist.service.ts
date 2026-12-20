import ipaddr from "ipaddr.js";
import { prisma } from "../../lib/prisma.js";
import { logger } from "../../utils/logger.js";
import { ApiError } from "../../utils/api-error.js";
import {
  CreateIpWhitelistInput,
  UpdateIpWhitelistInput,
  UpdateCustomerPolicyInput,
  IpWhitelistQueryParams,
  AccessLogQueryParams,
  detectIpVersion,
  normalizeIpAddress,
} from "./ip-whitelist.schema.js";

// In-memory cache for fast policy & active rules resolution
interface CachedCustomerPolicy {
  policy: {
    smppWhitelistEnabled: boolean;
    httpApiWhitelistEnabled: boolean;
    defaultAction: string;
  };
  activeRules: Array<{
    id: string;
    ipAddress: string;
    targetProtocol: string;
    expiresAt: Date | null;
  }>;
  cachedAt: number;
}

const CACHE_TTL_MS = 60 * 1000; // 60 seconds
const customerPolicyCache = new Map<string, CachedCustomerPolicy>();

/**
 * Normalizes an incoming client IP string.
 * Strips IPv4-mapped IPv6 prefixes (::ffff:) and trims whitespace.
 */
export function normalizeClientIp(rawIp: string): string {
  if (!rawIp) return "";
  let clean = rawIp.trim();
  if (clean.startsWith("::ffff:")) {
    clean = clean.substring(7);
  }
  return clean;
}

/**
 * Checks if a client IP matches a whitelist rule (single IP or CIDR subnet).
 * Supports IPv4 and IPv6.
 */
export function isIpMatch(clientIp: string, ruleIp: string): boolean {
  try {
    const cleanClient = normalizeClientIp(clientIp);
    const cleanRule = ruleIp.trim();

    if (!cleanClient || !cleanRule) return false;

    // Handle "all" wildcards if any
    if (cleanRule === "0.0.0.0/0" || cleanRule === "::/0") {
      return true;
    }

    // Direct string match check
    if (cleanClient === cleanRule) return true;

    // Parse client IP
    if (!ipaddr.isValid(cleanClient)) return false;
    let clientAddr = ipaddr.parse(cleanClient);
    if (clientAddr.kind() === "ipv6" && (clientAddr as ipaddr.IPv6).isIPv4MappedAddress()) {
      clientAddr = (clientAddr as ipaddr.IPv6).toIPv4Address();
    }

    // Check if rule is CIDR
    if (cleanRule.includes("/")) {
      const [range, prefix] = ipaddr.parseCIDR(cleanRule);
      let targetRange = range;
      if (targetRange.kind() === "ipv6" && (targetRange as ipaddr.IPv6).isIPv4MappedAddress()) {
        targetRange = (targetRange as ipaddr.IPv6).toIPv4Address();
      }

      if (clientAddr.kind() === targetRange.kind()) {
        return clientAddr.match(targetRange as any, prefix);
      }
      return false;
    }

    // Rule is single IP address
    if (ipaddr.isValid(cleanRule)) {
      let ruleAddr = ipaddr.parse(cleanRule);
      if (ruleAddr.kind() === "ipv6" && (ruleAddr as ipaddr.IPv6).isIPv4MappedAddress()) {
        ruleAddr = (ruleAddr as ipaddr.IPv6).toIPv4Address();
      }
      return clientAddr.toString() === ruleAddr.toString();
    }

    return false;
  } catch {
    return false;
  }
}

export const ipWhitelistService = {
  /**
   * Invalidate in-memory cache for a customer
   */
  invalidateCustomerCache(customerId: string) {
    customerPolicyCache.delete(customerId);
  },

  /**
   * Load customer security policy and active rules with in-memory caching
   */
  async getCustomerPolicyCached(customerId: string): Promise<CachedCustomerPolicy> {
    const now = Date.now();
    const cached = customerPolicyCache.get(customerId);
    if (cached && now - cached.cachedAt < CACHE_TTL_MS) {
      return cached;
    }

    const [policy, rules] = await Promise.all([
      prisma.customerIpSecurityPolicy.findUnique({
        where: { customerId },
      }),
      prisma.customerIpWhitelist.findMany({
        where: {
          customerId,
          status: "ACTIVE",
          deletedAt: null,
          OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }],
        },
        select: {
          id: true,
          ipAddress: true,
          targetProtocol: true,
          expiresAt: true,
        },
      }),
    ]);

    const result: CachedCustomerPolicy = {
      policy: {
        smppWhitelistEnabled: policy?.smppWhitelistEnabled ?? false,
        httpApiWhitelistEnabled: policy?.httpApiWhitelistEnabled ?? false,
        defaultAction: policy?.defaultAction ?? "DENY",
      },
      activeRules: rules,
      cachedAt: now,
    };

    customerPolicyCache.set(customerId, result);
    return result;
  },

  /**
   * Real-time HTTP API IP Whitelist Verification
   */
  async verifyHttpApiAccess(params: {
    customerId: string;
    clientIp: string;
    requestPath?: string;
  }): Promise<{ allowed: boolean; reason: string; ruleId?: string }> {
    const { customerId, clientIp, requestPath } = params;
    const cleanIp = normalizeClientIp(clientIp);

    const { policy, activeRules } = await this.getCustomerPolicyCached(customerId);

    // If HTTP API whitelisting is not enabled, permit access
    if (!policy.httpApiWhitelistEnabled) {
      return { allowed: true, reason: "HTTP API whitelist enforcement is disabled for this customer" };
    }

    // If enabled, match against active rules with protocol HTTP_API or BOTH
    const matchingRule = activeRules.find(
      (r) =>
        (r.targetProtocol === "HTTP_API" || r.targetProtocol === "BOTH") &&
        isIpMatch(cleanIp, r.ipAddress)
    );

    if (matchingRule) {
      // Record access asynchronously
      this.recordAccessLog({
        customerId,
        sourceIp: cleanIp,
        targetProtocol: "HTTP_API",
        accessDecision: "ALLOWED",
        reason: `Matched whitelist rule ${matchingRule.ipAddress}`,
        requestPath,
        whitelistEntryId: matchingRule.id,
      }).catch(() => {});

      return {
        allowed: true,
        reason: "Authorized IP",
        ruleId: matchingRule.id,
      };
    }

    // Blocked
    this.recordAccessLog({
      customerId,
      sourceIp: cleanIp,
      targetProtocol: "HTTP_API",
      accessDecision: "BLOCKED",
      reason: `Client IP ${cleanIp} is not in customer HTTP API whitelist`,
      requestPath,
    }).catch(() => {});

    return {
      allowed: false,
      reason: "Your source IP is not authorized to access this API.",
    };
  },

  /**
   * Real-time SMPP Ingress IP Whitelist Verification
   */
  async verifySmppAccess(params: {
    customerId: string;
    clientIp: string;
    systemId?: string;
  }): Promise<{ allowed: boolean; reason: string; ruleId?: string }> {
    const { customerId, clientIp, systemId } = params;
    const cleanIp = normalizeClientIp(clientIp);

    const { policy, activeRules } = await this.getCustomerPolicyCached(customerId);

    // If SMPP whitelisting is not enabled, permit access
    if (!policy.smppWhitelistEnabled) {
      return { allowed: true, reason: "SMPP whitelist enforcement is disabled for this customer" };
    }

    // Match against active rules with protocol SMPP or BOTH
    const matchingRule = activeRules.find(
      (r) =>
        (r.targetProtocol === "SMPP" || r.targetProtocol === "BOTH") &&
        isIpMatch(cleanIp, r.ipAddress)
    );

    if (matchingRule) {
      this.recordAccessLog({
        customerId,
        sourceIp: cleanIp,
        targetProtocol: "SMPP",
        accessDecision: "ALLOWED",
        reason: `Matched whitelist rule ${matchingRule.ipAddress}`,
        requestedSystemId: systemId,
        whitelistEntryId: matchingRule.id,
      }).catch(() => {});

      return {
        allowed: true,
        reason: "Authorized IP",
        ruleId: matchingRule.id,
      };
    }

    this.recordAccessLog({
      customerId,
      sourceIp: cleanIp,
      targetProtocol: "SMPP",
      accessDecision: "BLOCKED",
      reason: `Remote IP '${cleanIp}' is not whitelisted for customer SMPP access`,
      requestedSystemId: systemId,
    }).catch(() => {});

    return {
      allowed: false,
      reason: `Remote IP '${cleanIp}' is not authorized to bind via SMPP.`,
    };
  },

  /**
   * Record access decision in access logs
   */
  async recordAccessLog(data: {
    customerId?: string;
    whitelistEntryId?: string;
    sourceIp: string;
    targetProtocol: "HTTP_API" | "SMPP";
    requestPath?: string;
    requestedSystemId?: string;
    accessDecision: "ALLOWED" | "BLOCKED";
    reason: string;
  }) {
    try {
      await prisma.customerIpAccessLog.create({
        data: {
          customerId: data.customerId || null,
          whitelistEntryId: data.whitelistEntryId || null,
          sourceIp: data.sourceIp,
          targetProtocol: data.targetProtocol,
          requestPath: data.requestPath || null,
          requestedSystemId: data.requestedSystemId || null,
          accessDecision: data.accessDecision,
          reason: data.reason,
        },
      });
    } catch (err: any) {
      logger.error("IpWhitelistService", "Failed to record access log", { error: err?.message });
    }
  },

  /**
   * List IP Whitelist Rules with pagination, search, and filters
   */
  async listRules(query: IpWhitelistQueryParams) {
    const { page, limit, search, status, protocol, customerId } = query;
    const skip = (page - 1) * limit;

    const where: any = {
      deletedAt: null,
    };

    if (customerId) {
      where.customerId = customerId;
    }

    if (status !== "ALL") {
      where.status = status;
    }

    if (protocol !== "ALL") {
      where.targetProtocol = protocol;
    }

    if (search && search.trim()) {
      const s = search.trim();
      where.OR = [
        { ipAddress: { contains: s, mode: "insensitive" } },
        { description: { contains: s, mode: "insensitive" } },
        { customer: { displayName: { contains: s, mode: "insensitive" } } },
        { customer: { customerCode: { contains: s, mode: "insensitive" } } },
        { customer: { companyName: { contains: s, mode: "insensitive" } } },
      ];
    }

    const [total, rules] = await Promise.all([
      prisma.customerIpWhitelist.count({ where }),
      prisma.customerIpWhitelist.findMany({
        where,
        skip,
        take: limit,
        orderBy: { createdAt: "desc" },
        include: {
          customer: {
            select: {
              id: true,
              displayName: true,
              customerCode: true,
              companyName: true,
              accountStatus: true,
            },
          },
        },
      }),
    ]);

    return {
      rules,
      pagination: {
        total,
        page,
        limit,
        pages: Math.ceil(total / limit) || 1,
        totalRecords: total,
        totalPages: Math.ceil(total / limit) || 1,
        hasNextPage: page < (Math.ceil(total / limit) || 1),
        hasPreviousPage: page > 1,
      },
    };
  },

  /**
   * Get specific IP Whitelist Rule by ID
   */
  async getRuleById(id: string) {
    const rule = await prisma.customerIpWhitelist.findFirst({
      where: { id, deletedAt: null },
      include: {
        customer: {
          select: {
            id: true,
            displayName: true,
            customerCode: true,
            companyName: true,
            accountStatus: true,
          },
        },
        auditLogs: {
          orderBy: { createdAt: "desc" },
          take: 10,
        },
      },
    });

    if (!rule) {
      throw ApiError.notFound("IP Whitelist rule not found");
    }

    return rule;
  },

  /**
   * Add a new IP or CIDR to customer whitelist
   */
  async createRule(input: CreateIpWhitelistInput, adminId?: string) {
    // 1. Check customer exists
    const customer = await prisma.customer.findUnique({
      where: { id: input.customerId },
      select: { id: true, displayName: true, customerCode: true },
    });

    if (!customer) {
      throw ApiError.notFound("Selected customer not found in database");
    }

    // 2. Normalize IP and determine version
    const normalizedIp = normalizeIpAddress(input.ipAddress);
    const ipVersion = detectIpVersion(normalizedIp);

    // 3. Prevent duplicate active entry for same customer, normalized IP, and overlapping protocol
    const existing = await prisma.customerIpWhitelist.findFirst({
      where: {
        customerId: input.customerId,
        ipAddress: normalizedIp,
        deletedAt: null,
        status: { in: ["ACTIVE", "DISABLED"] },
        OR: [
          { targetProtocol: input.targetProtocol as any },
          { targetProtocol: "BOTH" },
          ...(input.targetProtocol === "BOTH" ? [{ targetProtocol: "HTTP_API" as any }, { targetProtocol: "SMPP" as any }] : []),
        ],
      },
    });

    if (existing) {
      throw ApiError.conflict(
        `An active rule for IP/CIDR '${normalizedIp}' with protocol '${existing.targetProtocol}' already exists for customer '${customer.displayName}'`
      );
    }

    // 4. Create rule
    const rule = await prisma.customerIpWhitelist.create({
      data: {
        customerId: input.customerId,
        ipAddress: normalizedIp,
        ipVersion,
        targetProtocol: input.targetProtocol,
        description: input.description || null,
        status: input.status,
        expiresAt: input.expiresAt || null,
        createdBy: adminId || "SYSTEM_ADMIN",
      },
      include: {
        customer: {
          select: {
            id: true,
            displayName: true,
            customerCode: true,
            companyName: true,
          },
        },
      },
    });

    // 5. Invalidate cache
    this.invalidateCustomerCache(input.customerId);

    // 6. Audit log
    await prisma.customerIpAuditLog.create({
      data: {
        customerId: input.customerId,
        whitelistEntryId: rule.id,
        performedBy: adminId || "SYSTEM_ADMIN",
        action: "CREATE_IP_RULE",
        newValues: {
          ipAddress: rule.ipAddress,
          targetProtocol: rule.targetProtocol,
          status: rule.status,
          description: rule.description,
          expiresAt: rule.expiresAt,
        },
      },
    });

    return rule;
  },

  /**
   * Update an existing IP whitelist rule
   */
  async updateRule(id: string, input: UpdateIpWhitelistInput, adminId?: string) {
    const existing = await prisma.customerIpWhitelist.findFirst({
      where: { id, deletedAt: null },
    });

    if (!existing) {
      throw ApiError.notFound("IP Whitelist rule not found");
    }

    const updated = await prisma.customerIpWhitelist.update({
      where: { id },
      data: {
        targetProtocol: input.targetProtocol ?? existing.targetProtocol,
        description: input.description !== undefined ? input.description : existing.description,
        status: input.status ?? existing.status,
        expiresAt: input.expiresAt !== undefined ? input.expiresAt : existing.expiresAt,
        updatedBy: adminId || "SYSTEM_ADMIN",
      },
      include: {
        customer: {
          select: {
            id: true,
            displayName: true,
            customerCode: true,
          },
        },
      },
    });

    this.invalidateCustomerCache(existing.customerId);

    await prisma.customerIpAuditLog.create({
      data: {
        customerId: existing.customerId,
        whitelistEntryId: id,
        performedBy: adminId || "SYSTEM_ADMIN",
        action: "UPDATE_IP_RULE",
        previousValues: {
          targetProtocol: existing.targetProtocol,
          status: existing.status,
          description: existing.description,
          expiresAt: existing.expiresAt,
        },
        newValues: {
          targetProtocol: updated.targetProtocol,
          status: updated.status,
          description: updated.description,
          expiresAt: updated.expiresAt,
        },
      },
    });

    return updated;
  },

  /**
   * Toggle rule status (ACTIVE <-> DISABLED)
   */
  async toggleRuleStatus(id: string, status: "ACTIVE" | "DISABLED", adminId?: string) {
    const existing = await prisma.customerIpWhitelist.findFirst({
      where: { id, deletedAt: null },
    });

    if (!existing) {
      throw ApiError.notFound("IP Whitelist rule not found");
    }

    const updated = await prisma.customerIpWhitelist.update({
      where: { id },
      data: {
        status,
        updatedBy: adminId || "SYSTEM_ADMIN",
      },
      include: {
        customer: {
          select: {
            id: true,
            displayName: true,
            customerCode: true,
          },
        },
      },
    });

    this.invalidateCustomerCache(existing.customerId);

    await prisma.customerIpAuditLog.create({
      data: {
        customerId: existing.customerId,
        whitelistEntryId: id,
        performedBy: adminId || "SYSTEM_ADMIN",
        action: `SET_STATUS_${status}`,
        previousValues: { status: existing.status },
        newValues: { status: updated.status },
      },
    });

    return updated;
  },

  /**
   * Soft-delete an IP whitelist rule
   */
  async deleteRule(id: string, adminId?: string) {
    const existing = await prisma.customerIpWhitelist.findFirst({
      where: { id, deletedAt: null },
    });

    if (!existing) {
      throw ApiError.notFound("IP Whitelist rule not found");
    }

    const deleted = await prisma.customerIpWhitelist.update({
      where: { id },
      data: {
        deletedAt: new Date(),
        status: "DISABLED",
        updatedBy: adminId || "SYSTEM_ADMIN",
      },
    });

    this.invalidateCustomerCache(existing.customerId);

    await prisma.customerIpAuditLog.create({
      data: {
        customerId: existing.customerId,
        whitelistEntryId: id,
        performedBy: adminId || "SYSTEM_ADMIN",
        action: "DELETE_IP_RULE",
        previousValues: {
          ipAddress: existing.ipAddress,
          targetProtocol: existing.targetProtocol,
          status: existing.status,
        },
        newValues: { deletedAt: deleted.deletedAt },
      },
    });

    return { message: "IP whitelist rule removed successfully", id };
  },

  /**
   * Get Customer Security Policy & Whitelist Stats
   */
  async getCustomerPolicy(customerId: string) {
    const customer = await prisma.customer.findUnique({
      where: { id: customerId },
      select: {
        id: true,
        displayName: true,
        customerCode: true,
        companyName: true,
        accountStatus: true,
      },
    });

    if (!customer) {
      throw ApiError.notFound("Customer not found");
    }

    let policy = await prisma.customerIpSecurityPolicy.findUnique({
      where: { customerId },
    });

    if (!policy) {
      // Return default unpersisted or create default
      policy = await prisma.customerIpSecurityPolicy.create({
        data: {
          customerId,
          smppWhitelistEnabled: false,
          httpApiWhitelistEnabled: false,
          defaultAction: "DENY",
        },
      });
    }

    const now = new Date();
    const [activeCount, expiredCount, disabledCount, totalBlocked, lastSuccess, lastBlocked] =
      await Promise.all([
        prisma.customerIpWhitelist.count({
          where: {
            customerId,
            status: "ACTIVE",
            deletedAt: null,
            OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
          },
        }),
        prisma.customerIpWhitelist.count({
          where: {
            customerId,
            deletedAt: null,
            expiresAt: { lte: now },
          },
        }),
        prisma.customerIpWhitelist.count({
          where: {
            customerId,
            status: "DISABLED",
            deletedAt: null,
          },
        }),
        prisma.customerIpAccessLog.count({
          where: {
            customerId,
            accessDecision: "BLOCKED",
          },
        }),
        prisma.customerIpAccessLog.findFirst({
          where: {
            customerId,
            accessDecision: "ALLOWED",
          },
          orderBy: { createdAt: "desc" },
          select: { createdAt: true, sourceIp: true, targetProtocol: true },
        }),
        prisma.customerIpAccessLog.findFirst({
          where: {
            customerId,
            accessDecision: "BLOCKED",
          },
          orderBy: { createdAt: "desc" },
          select: { createdAt: true, sourceIp: true, targetProtocol: true, reason: true },
        }),
      ]);

    return {
      customer,
      policy,
      stats: {
        activeRulesCount: activeCount,
        expiredRulesCount: expiredCount,
        disabledRulesCount: disabledCount,
        totalBlockedAttempts: totalBlocked,
        lastSuccessfulAccess: lastSuccess,
        lastBlockedAccess: lastBlocked,
      },
    };
  },

  /**
   * Update Customer Security Policy (enable/disable SMPP and HTTP API enforcement)
   */
  async updateCustomerPolicy(
    customerId: string,
    input: UpdateCustomerPolicyInput,
    adminId?: string
  ) {
    const customer = await prisma.customer.findUnique({
      where: { id: customerId },
    });

    if (!customer) {
      throw ApiError.notFound("Customer not found");
    }

    const existingPolicy = await prisma.customerIpSecurityPolicy.findUnique({
      where: { customerId },
    });

    const policy = await prisma.customerIpSecurityPolicy.upsert({
      where: { customerId },
      update: {
        smppWhitelistEnabled: input.smppWhitelistEnabled,
        httpApiWhitelistEnabled: input.httpApiWhitelistEnabled,
        defaultAction: input.defaultAction,
      },
      create: {
        customerId,
        smppWhitelistEnabled: input.smppWhitelistEnabled,
        httpApiWhitelistEnabled: input.httpApiWhitelistEnabled,
        defaultAction: input.defaultAction,
      },
    });

    this.invalidateCustomerCache(customerId);

    await prisma.customerIpAuditLog.create({
      data: {
        customerId,
        performedBy: adminId || "SYSTEM_ADMIN",
        action: "UPDATE_CUSTOMER_SECURITY_POLICY",
        previousValues: existingPolicy ? (existingPolicy as any) : null,
        newValues: {
          smppWhitelistEnabled: policy.smppWhitelistEnabled,
          httpApiWhitelistEnabled: policy.httpApiWhitelistEnabled,
          defaultAction: policy.defaultAction,
        },
      },
    });

    return policy;
  },

  /**
   * Get Access Logs
   */
  async getAccessLogs(query: AccessLogQueryParams) {
    const { page, limit, customerId, decision, protocol, search } = query;
    const skip = (page - 1) * limit;

    const where: any = {};

    if (customerId) {
      where.customerId = customerId;
    }

    if (decision !== "ALL") {
      where.accessDecision = decision;
    }

    if (protocol !== "ALL") {
      where.targetProtocol = protocol;
    }

    if (search && search.trim()) {
      const s = search.trim();
      where.OR = [
        { sourceIp: { contains: s, mode: "insensitive" } },
        { reason: { contains: s, mode: "insensitive" } },
        { customer: { displayName: { contains: s, mode: "insensitive" } } },
        { customer: { customerCode: { contains: s, mode: "insensitive" } } },
      ];
    }

    const [total, logs] = await Promise.all([
      prisma.customerIpAccessLog.count({ where }),
      prisma.customerIpAccessLog.findMany({
        where,
        skip,
        take: limit,
        orderBy: { createdAt: "desc" },
        include: {
          customer: {
            select: {
              id: true,
              displayName: true,
              customerCode: true,
            },
          },
          whitelistEntry: {
            select: {
              id: true,
              ipAddress: true,
              description: true,
            },
          },
        },
      }),
    ]);

    return {
      logs,
      pagination: {
        total,
        page,
        limit,
        pages: Math.ceil(total / limit) || 1,
        totalRecords: total,
        totalPages: Math.ceil(total / limit) || 1,
        hasNextPage: page < (Math.ceil(total / limit) || 1),
        hasPreviousPage: page > 1,
      },
    };
  },

  /**
   * Get Audit Logs
   */
  async getAuditLogs(page = 1, limit = 50, customerId?: string) {
    const skip = (page - 1) * limit;
    const where: any = {};
    if (customerId) where.customerId = customerId;

    const [total, logs] = await Promise.all([
      prisma.customerIpAuditLog.count({ where }),
      prisma.customerIpAuditLog.findMany({
        where,
        skip,
        take: limit,
        orderBy: { createdAt: "desc" },
        include: {
          customer: {
            select: {
              id: true,
              displayName: true,
              customerCode: true,
            },
          },
        },
      }),
    ]);

    return {
      logs,
      pagination: {
        total,
        page,
        limit,
        pages: Math.ceil(total / limit) || 1,
        totalRecords: total,
        totalPages: Math.ceil(total / limit) || 1,
        hasNextPage: page < (Math.ceil(total / limit) || 1),
        hasPreviousPage: page > 1,
      },
    };
  },

  /**
   * Real-time Security Summary Statistics for Dashboard
   */
  async getSecuritySummary() {
    const now = new Date();
    const oneDayAgo = new Date(Date.now() - 24 * 60 * 60 * 1000);

    const [
      totalActiveRules,
      totalDisabledRules,
      totalExpiredRules,
      protectedCustomersCount,
      blocked24h,
      blockedTotal,
      allowed24h,
      allowedTotal,
      protocolBreakdown,
    ] = await Promise.all([
      prisma.customerIpWhitelist.count({
        where: {
          status: "ACTIVE",
          deletedAt: null,
          OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
        },
      }),
      prisma.customerIpWhitelist.count({
        where: { status: "DISABLED", deletedAt: null },
      }),
      prisma.customerIpWhitelist.count({
        where: { deletedAt: null, expiresAt: { lte: now } },
      }),
      prisma.customerIpSecurityPolicy.count({
        where: {
          OR: [{ smppWhitelistEnabled: true }, { httpApiWhitelistEnabled: true }],
        },
      }),
      prisma.customerIpAccessLog.count({
        where: {
          accessDecision: "BLOCKED",
          createdAt: { gte: oneDayAgo },
        },
      }),
      prisma.customerIpAccessLog.count({
        where: { accessDecision: "BLOCKED" },
      }),
      prisma.customerIpAccessLog.count({
        where: {
          accessDecision: "ALLOWED",
          createdAt: { gte: oneDayAgo },
        },
      }),
      prisma.customerIpAccessLog.count({
        where: { accessDecision: "ALLOWED" },
      }),
      prisma.customerIpWhitelist.groupBy({
        by: ["targetProtocol"],
        where: { status: "ACTIVE", deletedAt: null },
        _count: { id: true },
      }),
    ]);

    const protocolCounts = {
      HTTP_API: 0,
      SMPP: 0,
      BOTH: 0,
    };
    for (const p of protocolBreakdown) {
      if (p.targetProtocol in protocolCounts) {
        protocolCounts[p.targetProtocol as keyof typeof protocolCounts] = p._count.id;
      }
    }

    return {
      totalActiveRules,
      totalDisabledRules,
      totalExpiredRules,
      protectedCustomersCount,
      blockedAttempts24h: blocked24h,
      blockedAttemptsTotal: blockedTotal,
      allowedAttempts24h: allowed24h,
      allowedAttemptsTotal: allowedTotal,
      protocolCounts,
      firewallStatus: {
        active: false,
        layer1ApplicationActive: true,
        layer2NetworkActive: false,
        mode: "APPLICATION_LEVEL_ONLY",
        label: "STANDBY (Application Protection Active; Kernel Firewall Sync Inactive)",
        reason:
          "WebstudioSMS ingress ports (HTTP 443 & SMPP 2775) are multi-tenant shared endpoints. IP whitelisting is actively enforced per-customer at application layer by Node.js and SMPP verifyBind.",
      },
    };
  },
};
