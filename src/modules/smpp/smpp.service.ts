import crypto from "crypto";
import bcrypt from "bcrypt";
import smpp from "smpp";
import { prisma } from "../../lib/prisma.js";
import { ApiError } from "../../utils/api-error.js";
import { decryptCredential } from "../../utils/crypto.js";
import { ipWhitelistService } from "../ip-whitelist/ip-whitelist.service.js";
import { CreateSmppAccountInput, UpdateSmppAccountInput } from "./smpp.schema.js";
import { senderSelectionEngine } from "../sender-id/sender-id-selection.engine.js";
import { destinationResolverService } from "../switching/destination-resolver.service.js";
import {
  routingEngineService,
  NetworkMetadataSource,
  NetworkMetadataStatus,
} from "../switching/routing-engine.service.js";
import { getSupplierAdapter, isBulkSmsBdSupplier } from "../supplier/adapters/adapter.factory.js";
import { getTodaySupplierAttemptCounts, resolveDailySupplierCap } from "../supplier/supplier.service.js";
import { smppSessionManager } from "./smpp-session.manager.js";
import { env } from "../../config/env.js";
import { dlrPolicyService } from "../dlr-retry/dlr-policy.service.js";
import { dlrRetryEngine } from "../dlr-retry/dlr-retry.engine.js";

// Cryptographically secure SMPP password generator (SMPP 3.4 max length compatible)
function generateSecureSmppPassword(length = 10): string {
  const charset = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$";
  let password = "";
  const randomBytes = crypto.randomBytes(length);
  for (let i = 0; i < length; i++) {
    const byte = randomBytes[i] ?? 0;
    password += charset[byte % charset.length];
  }
  return password;
}

// Generate unique System ID (&le; 16 characters for SMPP 3.4 compatibility)
function generateUniqueSystemId(baseName: string): string {
  const clean = baseName
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "")
    .slice(0, 8);
  const suffix = crypto.randomBytes(3).toString("hex").slice(0, 5);
  return `${clean}_${suffix}`.slice(0, 16);
}

// Generate unique Account Code
function generateAccountCode(customerCode: string, count: number): string {
  const seq = String(count + 1).padStart(2, "0");
  return `SMPP-${customerCode}-${seq}`;
}

export const smppService = {
  /**
   * Provision a new Customer SMPP Account
   */
  async createAccount(data: CreateSmppAccountInput, userId?: string) {
    const customer = await prisma.customer.findUnique({
      where: { id: data.customerId },
      include: { _count: { select: { smppAccounts: true } } },
    });

    if (!customer) {
      throw ApiError.notFound("Selected customer not found in database");
    }

    // 1. Determine System ID
    let systemId = data.systemId?.trim().toLowerCase();
    if (!systemId) {
      systemId = generateUniqueSystemId(customer.customerCode || customer.displayName);
    }

    // Ensure System ID uniqueness (SMPP logins must be globally unique)
    const existing = await prisma.customerSmppAccount.findFirst({
      where: { systemId, deletedAt: null },
    });
    if (existing) {
      throw ApiError.conflict(`SMPP System ID '${systemId}' is already in use by another account.`);
    }

    // 2. Generate or validate password
    const rawPassword = data.password?.trim() || generateSecureSmppPassword(10);
    const passwordHash = await bcrypt.hash(rawPassword, 12);
    const passwordPrefix = rawPassword.slice(0, 3) + "...";

    // 3. Generate internal account code
    const accountCode = generateAccountCode(customer.customerCode, customer._count.smppAccounts);

    // 4. Resolve Bind Permissions
    let bindTransmitterEnabled = data.bindTransmitterEnabled ?? true;
    let bindReceiverEnabled = data.bindReceiverEnabled ?? true;
    let bindTransceiverEnabled = data.bindTransceiverEnabled ?? true;

    if (data.bindType === "Transceiver") {
      bindTransceiverEnabled = true;
      bindTransmitterEnabled = false;
      bindReceiverEnabled = false;
    } else if (data.bindType === "Transmitter") {
      bindTransmitterEnabled = true;
      bindTransceiverEnabled = false;
      bindReceiverEnabled = false;
    } else if (data.bindType === "Receiver") {
      bindReceiverEnabled = true;
      bindTransceiverEnabled = false;
      bindTransmitterEnabled = false;
    }

    // 5. Create account in database
    const smppAccount = await prisma.customerSmppAccount.create({
      data: {
        customerId: customer.id,
        accountName: data.accountName.trim(),
        accountCode,
        systemId,
        passwordHash,
        passwordPrefix,
        bindTransmitterEnabled,
        bindReceiverEnabled,
        bindTransceiverEnabled,
        smppVersion: data.smppVersion || "3.4",
        systemType: data.systemType?.trim() || null,
        addressTon: data.addressTon ?? 0,
        addressNpi: data.addressNpi ?? 0,
        addressRange: data.addressRange?.trim() || null,
        maxSessions: data.maxSessions ?? 1,
        tpsLimit: data.tpsLimit ?? 50,
        dailyMessageLimit: data.dailyMessageLimit ? BigInt(data.dailyMessageLimit) : null,
        accountStatus: data.accountStatus || "ACTIVE",
        ipWhitelistEnabled: data.ipWhitelistEnabled ?? false,
        moEnabled: data.moEnabled ?? false,
        mtEnabled: data.mtEnabled ?? true,
        dlrEnabled: data.dlrEnabled ?? true,
        notes: data.notes?.trim() || null,
        expiresAt: data.expiresAt ? new Date(data.expiresAt) : null,
      },
    });

    // 6. Handle Allowed IPs
    if (data.allowedIps) {
      const ips = Array.isArray(data.allowedIps)
        ? data.allowedIps
        : data.allowedIps.split(",").map((s) => s.trim()).filter(Boolean);

      for (const ip of ips) {
        if (ip) {
          await prisma.customerSmppAllowedIp.create({
            data: {
              smppAccountId: smppAccount.id,
              ipAddress: ip,
            },
          }).catch(() => {});
        }
      }
    }

    // 7. Handle Allowed Sender IDs
    if (data.allowedSenderIds) {
      const senders = Array.isArray(data.allowedSenderIds)
        ? data.allowedSenderIds
        : data.allowedSenderIds.split(",").map((s) => s.trim()).filter(Boolean);

      for (const s of senders) {
        if (s) {
          await prisma.customerSmppSenderId.create({
            data: {
              smppAccountId: smppAccount.id,
              senderId: s,
              status: "APPROVED",
            },
          }).catch(() => {});
        }
      }
    }

    // 8. Handle Allowed Destinations
    if (data.allowedDestinations) {
      const dests = Array.isArray(data.allowedDestinations)
        ? data.allowedDestinations
        : data.allowedDestinations.split(",").map((s) => s.trim()).filter(Boolean);

      for (const d of dests) {
        if (d) {
          await prisma.customerSmppDestinationPermission.create({
            data: {
              smppAccountId: smppAccount.id,
              countryCode: d,
              enabled: true,
            },
          }).catch(() => {});
        }
      }
    }

    // 9. Audit Logging
    await prisma.customerSmppAuditLog.create({
      data: {
        smppAccountId: smppAccount.id,
        performedBy: userId || "SYSTEM",
        action: "SMPP_ACCOUNT_CREATED",
        newValues: {
          accountCode,
          systemId,
          maxSessions: smppAccount.maxSessions,
          tpsLimit: smppAccount.tpsLimit,
          accountStatus: smppAccount.accountStatus,
        },
      },
    });

    await prisma.customerAuditLog.create({
      data: {
        customerId: customer.id,
        action: "PROVISION_SMPP_ACCOUNT",
        performedBy: userId || "SYSTEM",
        details: `Provisioned SMPP Account '${smppAccount.accountName}' (System ID: ${systemId})`,
      },
    });

    // 10. Return account with one-time plaintext password
    return {
      account: {
        id: smppAccount.id,
        customerId: smppAccount.customerId,
        customerName: customer.displayName,
        customerCode: customer.customerCode,
        accountName: smppAccount.accountName,
        accountCode: smppAccount.accountCode,
        systemId: smppAccount.systemId,
        passwordPrefix: smppAccount.passwordPrefix,
        bindTransmitterEnabled: smppAccount.bindTransmitterEnabled,
        bindReceiverEnabled: smppAccount.bindReceiverEnabled,
        bindTransceiverEnabled: smppAccount.bindTransceiverEnabled,
        smppVersion: smppAccount.smppVersion,
        systemType: smppAccount.systemType,
        addressTon: smppAccount.addressTon,
        addressNpi: smppAccount.addressNpi,
        addressRange: smppAccount.addressRange,
        maxSessions: smppAccount.maxSessions,
        tpsLimit: smppAccount.tpsLimit,
        accountStatus: smppAccount.accountStatus,
        ipWhitelistEnabled: smppAccount.ipWhitelistEnabled,
        moEnabled: smppAccount.moEnabled,
        mtEnabled: smppAccount.mtEnabled,
        dlrEnabled: smppAccount.dlrEnabled,
        host: "smpp.webstudiosms.com",
        port: 2775,
        activeSessions: 0,
        createdAt: smppAccount.createdAt,
      },
      // IMPORTANT: Plaintext password is returned ONLY ONCE upon creation
      generatedPassword: rawPassword,
    };
  },

  /**
   * List SMPP accounts (search, filter, pagination, stats)
   */
  async listAccounts(query: {
    page?: number | string;
    limit?: number | string;
    search?: string;
    status?: string;
    customerId?: string;
  }) {
    const page = Math.max(1, Number(query.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(query.limit) || 50));
    const skip = (page - 1) * limit;

    const where: any = {
      deletedAt: null,
    };

    if (query.customerId) {
      where.customerId = query.customerId;
    }

    if (query.status && query.status !== "ALL") {
      where.accountStatus = query.status;
    }

    if (query.search && query.search.trim()) {
      const s = query.search.trim();
      where.OR = [
        { systemId: { contains: s, mode: "insensitive" } },
        { accountName: { contains: s, mode: "insensitive" } },
        { accountCode: { contains: s, mode: "insensitive" } },
        { customer: { displayName: { contains: s, mode: "insensitive" } } },
        { customer: { customerCode: { contains: s, mode: "insensitive" } } },
        { allowedIps: { some: { ipAddress: { contains: s } } } },
      ];
    }

    const [items, total, statsGroup] = await Promise.all([
      prisma.customerSmppAccount.findMany({
        where,
        orderBy: { createdAt: "desc" },
        skip,
        take: limit,
        include: {
          customer: {
            select: {
              id: true,
              customerCode: true,
              displayName: true,
              companyName: true,
              accountStatus: true,
            },
          },
          allowedIps: {
            select: { id: true, ipAddress: true, description: true },
          },
          senderIds: {
            select: { id: true, senderId: true, status: true },
          },
          destinationPermissions: {
            select: { id: true, countryCode: true, enabled: true },
          },
          sessions: {
            where: { sessionStatus: "BOUND" },
            select: { id: true },
          },
        },
      }),
      prisma.customerSmppAccount.count({ where }),
      prisma.customerSmppAccount.groupBy({
        by: ["accountStatus"],
        where: { deletedAt: null },
        _count: { id: true },
        _sum: { tpsLimit: true, maxSessions: true },
      }),
    ]);

    let activeAccounts = 0;
    let suspendedAccounts = 0;
    let pendingAccounts = 0;
    let inactiveAccounts = 0;
    let totalTpsAllocated = 0;
    let maxSessionsAllocated = 0;
    let totalAccounts = 0;

    for (const g of statsGroup) {
      const count = g._count.id;
      totalAccounts += count;
      totalTpsAllocated += g._sum.tpsLimit || 0;
      maxSessionsAllocated += g._sum.maxSessions || 0;

      if (g.accountStatus === "ACTIVE") activeAccounts += count;
      else if (g.accountStatus === "SUSPENDED") suspendedAccounts += count;
      else if (g.accountStatus === "PENDING") pendingAccounts += count;
      else if (g.accountStatus === "INACTIVE") inactiveAccounts += count;
    }

    const formattedItems = items.map((a) => {
      // Determine bind label
      let bindLabel = "Transceiver";
      if (a.bindTransceiverEnabled && !a.bindTransmitterEnabled && !a.bindReceiverEnabled) {
        bindLabel = "Transceiver (TRX)";
      } else if (a.bindTransmitterEnabled && !a.bindReceiverEnabled && !a.bindTransceiverEnabled) {
        bindLabel = "Transmitter (TX)";
      } else if (a.bindReceiverEnabled && !a.bindTransmitterEnabled && !a.bindTransceiverEnabled) {
        bindLabel = "Receiver (RX)";
      } else if (a.bindTransceiverEnabled && a.bindTransmitterEnabled) {
        bindLabel = "Multi-Bind (TRX/TX)";
      }

      return {
        id: a.id,
        customerId: a.customerId,
        customerName: a.customer.displayName,
        customerCode: a.customer.customerCode,
        companyName: a.customer.companyName,
        accountName: a.accountName,
        accountCode: a.accountCode,
        systemId: a.systemId,
        passwordPrefix: a.passwordPrefix || "••••",
        host: "smpp.webstudiosms.com",
        port: 2775,
        bindType: bindLabel,
        bindTransmitterEnabled: a.bindTransmitterEnabled,
        bindReceiverEnabled: a.bindReceiverEnabled,
        bindTransceiverEnabled: a.bindTransceiverEnabled,
        smppVersion: a.smppVersion,
        systemType: a.systemType || "SMS",
        addressTon: a.addressTon,
        addressNpi: a.addressNpi,
        addressRange: a.addressRange,
        maxSessions: a.maxSessions,
        activeSessions: a.sessions.length, // Currently 0 since listener is in standby
        tpsLimit: a.tpsLimit,
        dailyMessageLimit: a.dailyMessageLimit ? Number(a.dailyMessageLimit) : null,
        accountStatus: a.accountStatus,
        ipWhitelistEnabled: a.ipWhitelistEnabled,
        allowedIps: a.allowedIps.map((ip) => ip.ipAddress),
        allowedSenderIds: a.senderIds.map((s) => s.senderId),
        allowedDestinations: a.destinationPermissions.map((d) => d.countryCode),
        moEnabled: a.moEnabled,
        mtEnabled: a.mtEnabled,
        dlrEnabled: a.dlrEnabled,
        lastConnected: a.lastConnectedAt ? a.lastConnectedAt.toISOString() : "Never",
        expiresAt: a.expiresAt ? a.expiresAt.toISOString() : null,
        notes: a.notes,
        createdAt: a.createdAt.toISOString(),
        updatedAt: a.updatedAt.toISOString(),
      };
    });

    return {
      items: formattedItems,
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit) || 1,
      },
      stats: {
        totalAccounts,
        activeAccounts,
        suspendedAccounts,
        pendingAccounts,
        inactiveAccounts,
        totalTpsAllocated,
        maxSessionsAllocated,
        serverListenerStatus: "STANDBY",
      },
    };
  },

  /**
   * Get single SMPP account by ID
   */
  async getAccountById(id: string) {
    const a = await prisma.customerSmppAccount.findFirst({
      where: { id, deletedAt: null },
      include: {
        customer: true,
        allowedIps: true,
        senderIds: true,
        destinationPermissions: true,
        sessions: {
          orderBy: { connectedAt: "desc" },
          take: 20,
        },
        auditLogs: {
          orderBy: { createdAt: "desc" },
          take: 20,
        },
        usage: {
          orderBy: { usageDate: "desc" },
          take: 30,
        },
      },
    });

    if (!a) {
      throw ApiError.notFound("Customer SMPP account not found");
    }

    return {
      id: a.id,
      customerId: a.customerId,
      customer: {
        id: a.customer.id,
        customerCode: a.customer.customerCode,
        displayName: a.customer.displayName,
        companyName: a.customer.companyName,
        accountStatus: a.customer.accountStatus,
      },
      accountName: a.accountName,
      accountCode: a.accountCode,
      systemId: a.systemId,
      passwordPrefix: a.passwordPrefix,
      host: "smpp.webstudiosms.com",
      port: 2775,
      bindTransmitterEnabled: a.bindTransmitterEnabled,
      bindReceiverEnabled: a.bindReceiverEnabled,
      bindTransceiverEnabled: a.bindTransceiverEnabled,
      smppVersion: a.smppVersion,
      systemType: a.systemType,
      addressTon: a.addressTon,
      addressNpi: a.addressNpi,
      addressRange: a.addressRange,
      maxSessions: a.maxSessions,
      tpsLimit: a.tpsLimit,
      dailyMessageLimit: a.dailyMessageLimit ? Number(a.dailyMessageLimit) : null,
      accountStatus: a.accountStatus,
      ipWhitelistEnabled: a.ipWhitelistEnabled,
      allowedIps: a.allowedIps,
      senderIds: a.senderIds,
      destinationPermissions: a.destinationPermissions,
      sessions: a.sessions,
      auditLogs: a.auditLogs,
      usage: a.usage,
      moEnabled: a.moEnabled,
      mtEnabled: a.mtEnabled,
      dlrEnabled: a.dlrEnabled,
      lastConnectedAt: a.lastConnectedAt,
      expiresAt: a.expiresAt,
      notes: a.notes,
      createdAt: a.createdAt,
      updatedAt: a.updatedAt,
    };
  },

  /**
   * Update SMPP account configuration
   */
  async updateAccount(id: string, data: UpdateSmppAccountInput, userId?: string) {
    const account = await prisma.customerSmppAccount.findFirst({
      where: { id, deletedAt: null },
    });
    if (!account) throw ApiError.notFound("Customer SMPP account not found");

    const previousValues = {
      accountName: account.accountName,
      maxSessions: account.maxSessions,
      tpsLimit: account.tpsLimit,
      accountStatus: account.accountStatus,
      ipWhitelistEnabled: account.ipWhitelistEnabled,
    };

    const updated = await prisma.customerSmppAccount.update({
      where: { id: account.id },
      data: {
        accountName: data.accountName?.trim() || undefined,
        bindTransmitterEnabled: data.bindTransmitterEnabled,
        bindReceiverEnabled: data.bindReceiverEnabled,
        bindTransceiverEnabled: data.bindTransceiverEnabled,
        systemType: data.systemType !== undefined ? data.systemType?.trim() : undefined,
        addressTon: data.addressTon,
        addressNpi: data.addressNpi,
        addressRange: data.addressRange !== undefined ? data.addressRange?.trim() : undefined,
        maxSessions: data.maxSessions,
        tpsLimit: data.tpsLimit,
        dailyMessageLimit: data.dailyMessageLimit !== undefined ? (data.dailyMessageLimit ? BigInt(data.dailyMessageLimit) : null) : undefined,
        accountStatus: data.accountStatus,
        ipWhitelistEnabled: data.ipWhitelistEnabled,
        moEnabled: data.moEnabled,
        mtEnabled: data.mtEnabled,
        dlrEnabled: data.dlrEnabled,
        notes: data.notes !== undefined ? data.notes?.trim() : undefined,
        expiresAt: data.expiresAt !== undefined ? (data.expiresAt ? new Date(data.expiresAt) : null) : undefined,
      },
    });

    // Update Allowed IPs if provided
    if (data.allowedIps !== undefined) {
      await prisma.customerSmppAllowedIp.deleteMany({ where: { smppAccountId: id } });
      const ips = Array.isArray(data.allowedIps)
        ? data.allowedIps
        : (data.allowedIps || "").split(",").map((s) => s.trim()).filter(Boolean);
      for (const ip of ips) {
        await prisma.customerSmppAllowedIp.create({
          data: { smppAccountId: id, ipAddress: ip },
        }).catch(() => {});
      }
    }

    // Audit Log
    await prisma.customerSmppAuditLog.create({
      data: {
        smppAccountId: id,
        performedBy: userId || "SYSTEM",
        action: "SMPP_ACCOUNT_UPDATED",
        previousValues,
        newValues: data as any,
      },
    });

    return this.getAccountById(id);
  },

  /**
   * Toggle SMPP Account Status (ACTIVE, INACTIVE, SUSPENDED, PENDING)
   */
  async toggleStatus(id: string, status: "PENDING" | "ACTIVE" | "INACTIVE" | "SUSPENDED", userId?: string) {
    const account = await prisma.customerSmppAccount.findFirst({
      where: { id, deletedAt: null },
    });
    if (!account) throw ApiError.notFound("Customer SMPP account not found");

    const previousStatus = account.accountStatus;

    const updated = await prisma.customerSmppAccount.update({
      where: { id },
      data: { accountStatus: status },
    });

    await prisma.customerSmppAuditLog.create({
      data: {
        smppAccountId: id,
        performedBy: userId || "SYSTEM",
        action: "STATUS_CHANGE",
        previousValues: { status: previousStatus },
        newValues: { status },
      },
    });

    return updated;
  },

  /**
   * Rotate SMPP Password (Secret returned ONLY ONCE)
   */
  async rotatePassword(id: string, userId?: string) {
    const account = await prisma.customerSmppAccount.findFirst({
      where: { id, deletedAt: null },
      include: { customer: true },
    });
    if (!account) throw ApiError.notFound("Customer SMPP account not found");

    const newRawPassword = generateSecureSmppPassword(10);
    const passwordHash = await bcrypt.hash(newRawPassword, 12);
    const passwordPrefix = newRawPassword.slice(0, 3) + "...";

    await prisma.customerSmppAccount.update({
      where: { id },
      data: {
        passwordHash,
        passwordPrefix,
      },
    });

    await prisma.customerSmppAuditLog.create({
      data: {
        smppAccountId: id,
        performedBy: userId || "SYSTEM",
        action: "PASSWORD_ROTATED",
        newValues: {
          systemId: account.systemId,
          rotatedAt: new Date().toISOString(),
        },
      },
    });

    return {
      success: true,
      id: account.id,
      systemId: account.systemId,
      customerName: account.customer.displayName,
      generatedPassword: newRawPassword,
    };
  },

  /**
   * Soft-delete SMPP account
   */
  async softDeleteAccount(id: string, userId?: string) {
    const account = await prisma.customerSmppAccount.findFirst({
      where: { id, deletedAt: null },
    });
    if (!account) throw ApiError.notFound("Customer SMPP account not found");

    await prisma.customerSmppAccount.update({
      where: { id },
      data: {
        deletedAt: new Date(),
        accountStatus: "INACTIVE",
      },
    });

    await prisma.customerSmppAuditLog.create({
      data: {
        smppAccountId: id,
        performedBy: userId || "SYSTEM",
        action: "SMPP_ACCOUNT_DELETED",
      },
    });

    return { success: true, id };
  },

  /**
   * Add Allowed IP to SMPP Account
   */
  async addAllowedIp(accountId: string, data: { ipAddress: string; description?: string }, userId?: string) {
    const account = await prisma.customerSmppAccount.findFirst({
      where: { id: accountId, deletedAt: null },
    });
    if (!account) throw ApiError.notFound("SMPP account not found");

    const ip = await prisma.customerSmppAllowedIp.upsert({
      where: {
        smppAccountId_ipAddress: {
          smppAccountId: accountId,
          ipAddress: data.ipAddress.trim(),
        },
      },
      update: {
        description: data.description?.trim(),
      },
      create: {
        smppAccountId: accountId,
        ipAddress: data.ipAddress.trim(),
        description: data.description?.trim(),
      },
    });

    return ip;
  },

  /**
   * Remove Allowed IP
   */
  async removeAllowedIp(accountId: string, ipId: string, userId?: string) {
    await prisma.customerSmppAllowedIp.deleteMany({
      where: { id: ipId, smppAccountId: accountId },
    });
    return { success: true, ipId };
  },

  /**
   * Get Server Listener Status
   */
  async getServerStatus() {
    const activeCount = smppSessionManager.getActiveConnectionsCount();
    const activeDbSessions = await prisma.customerSmppSession.count({
      where: { sessionStatus: "BOUND" },
    }).catch(() => 0);

    const isRunning = smppSessionManager.isListening() || activeCount > 0;
    return {
      running: isRunning,
      port: env.SMPP_PORT || 2775,
      protocol: "SMPP v3.4",
      host: env.SMPP_HOST === "0.0.0.0" ? "smpp.webstudiosms.com" : env.SMPP_HOST,
      status: isRunning ? "RUNNING" : "STANDBY_READY",
      message: isRunning
        ? `WebstudioSMS SMPP TCP listener is actively processing binds on port ${env.SMPP_PORT || 2775}.`
        : `WebstudioSMS SMPP TCP daemon configured for port ${env.SMPP_PORT || 2775}. Start daemon with 'npm run start:smpp'.`,
      activeConnectionsCount: Math.max(activeCount, activeDbSessions),
    };
  },

  // =========================================================================
  // RUNTIME SMPP SERVICE INTERFACE (Used by SMPP TCP daemon when deployed)
  // =========================================================================

  /**
   * Verify SMPP Bind Request (used by SMPP server on client connect)
   */
  async verifyBind(systemId: string, passwordPlain: string, remoteIp: string, bindType: "TRANSMITTER" | "RECEIVER" | "TRANSCEIVER") {
    const account = await prisma.customerSmppAccount.findFirst({
      where: {
        systemId: systemId.toLowerCase(),
        deletedAt: null,
      },
      include: {
        customer: true,
        allowedIps: true,
        sessions: {
          where: { sessionStatus: "BOUND" },
        },
      },
    });

    if (!account) {
      return {
        success: false,
        errorCode: "ESME_RINVSYSID",
        reason: "Invalid SMPP System ID",
      };
    }

    if (account.accountStatus !== "ACTIVE" || account.customer.accountStatus !== "ACTIVE") {
      return {
        success: false,
        errorCode: "ESME_RBINDFAIL",
        reason: "SMPP account or customer is inactive/suspended",
      };
    }

    if (account.expiresAt && account.expiresAt < new Date()) {
      return {
        success: false,
        errorCode: "ESME_RBINDFAIL",
        reason: "SMPP account has expired",
      };
    }

    // Customer-level Ingress Security Policy (SMPP IP Whitelisting)
    const customerIpCheck = await ipWhitelistService.verifySmppAccess({
      customerId: account.customerId,
      clientIp: remoteIp,
      systemId: account.systemId,
    });

    if (!customerIpCheck.allowed) {
      return {
        success: false,
        errorCode: "ESME_RBINDFAIL",
        reason: customerIpCheck.reason,
      };
    }

    // Account-level IP Whitelist verification (if account specifically has IP restrictions enabled)
    if (account.ipWhitelistEnabled && account.allowedIps.length > 0) {
      const allowed = account.allowedIps.some((ip) => ip.ipAddress === remoteIp || ip.ipAddress === "0.0.0.0/0");
      if (!allowed) {
        return {
          success: false,
          errorCode: "ESME_RBINDFAIL",
          reason: `Remote IP '${remoteIp}' is not whitelisted for this SMPP account`,
        };
      }
    }

    // Bind Type verification
    if (bindType === "TRANSMITTER" && !account.bindTransmitterEnabled && !account.bindTransceiverEnabled) {
      return {
        success: false,
        errorCode: "ESME_RBINDFAIL",
        reason: "Transmitter bind is not permitted for this SMPP account",
      };
    }
    if (bindType === "RECEIVER" && !account.bindReceiverEnabled && !account.bindTransceiverEnabled) {
      return {
        success: false,
        errorCode: "ESME_RBINDFAIL",
        reason: "Receiver bind is not permitted for this SMPP account",
      };
    }
    if (bindType === "TRANSCEIVER" && !account.bindTransceiverEnabled) {
      return {
        success: false,
        errorCode: "ESME_RBINDFAIL",
        reason: "Transceiver bind is not permitted for this SMPP account",
      };
    }

    // Password verification
    const passwordValid = await bcrypt.compare(passwordPlain, account.passwordHash);
    if (!passwordValid) {
      return {
        success: false,
        errorCode: "ESME_RINVPASWD",
        reason: "Invalid SMPP password",
      };
    }

    // Session quota check
    if (account.sessions.length >= account.maxSessions) {
      return {
        success: false,
        errorCode: "ESME_RALYBND",
        reason: `Maximum concurrent sessions limit reached (${account.maxSessions} sessions max)`,
      };
    }

    // Update last connected time
    await prisma.customerSmppAccount.update({
      where: { id: account.id },
      data: { lastConnectedAt: new Date() },
    });

    return {
      success: true,
      account,
      customer: account.customer,
    };
  },

  /**
   * Process incoming SMPP submit_sm PDU
   * Reuses the switching core: destination resolution, sender selection, wallet deduction, routing & supplier dispatch
   */
  async processSmppSubmit(params: {
    smppAccountId: string;
    customerId: string;
    sourceAddr: string;
    destinationAddr: string;
    sourceAddrTon?: number;
    sourceAddrNpi?: number;
    destAddrTon?: number;
    destAddrNpi?: number;
    messageText: string;
    registeredDelivery?: number;
    esmClass?: number;
    dataCoding?: number;
    clientIp?: string;
    networkMetadata?: {
      mcc?: string | null;
      mnc?: string | null;
      operatorName?: string | null;
      metadataSource?: NetworkMetadataSource;
      metadataStatus?: NetworkMetadataStatus;
    };
  }): Promise<{ success: boolean; messageId?: string; errorCode?: number; reason?: string }> {
    const correlationId = `REV-SUB-${Date.now().toString(36).toUpperCase()}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;

    const cleanTo = (params.destinationAddr || "").trim().replace(/[^0-9]/g, "");
    if (!cleanTo || cleanTo.length < 8) {
      console.warn(`[SMPP][${correlationId}] Invalid destination: '${params.destinationAddr}'`);
      return {
        success: false,
        errorCode: smpp.ESME_RINVDSTADR,
        reason: "Invalid destination phone number",
      };
    }

    const cleanMessage = (params.messageText || "").trim();
    if (!cleanMessage) {
      console.warn(`[SMPP][${correlationId}] Empty message payload rejected for destination ${cleanTo}`);
      return {
        success: false,
        errorCode: smpp.ESME_RINVMSGLEN,
        reason: "Message payload cannot be empty",
      };
    }

    // 1. Verify SMPP Account and Customer status
    const account = await prisma.customerSmppAccount.findUnique({
      where: { id: params.smppAccountId },
      include: {
        customer: true,
        destinationPermissions: true,
        senderIds: true,
      },
    });

    if (!account || account.accountStatus !== "ACTIVE" || account.customer.accountStatus !== "ACTIVE") {
      console.warn(`[SMPP][${correlationId}] Account/Customer inactive: account=${account?.systemId} status=${account?.accountStatus} custStatus=${account?.customer?.accountStatus}`);
      return {
        success: false,
        errorCode: smpp.ESME_RSUBMITFAIL,
        reason: "SMPP account or customer is inactive/suspended",
      };
    }

    if (!account.mtEnabled) {
      console.warn(`[SMPP][${correlationId}] Outbound MT disabled for account=${account.systemId}`);
      return {
        success: false,
        errorCode: smpp.ESME_RSERTYPUNAUTH,
        reason: "Outbound MT messaging is not enabled for this SMPP account",
      };
    }

    // 2. Destination Permission Check
    if (account.destinationPermissions.length > 0) {
      const isAllowed = account.destinationPermissions.some((perm) => {
        if (!perm.enabled) return false;
        if (perm.prefix && cleanTo.startsWith(perm.prefix)) return true;
        if (cleanTo.startsWith(perm.countryCode)) return true;
        return false;
      });

      if (!isAllowed) {
        console.warn(`[SMPP][${correlationId}] Destination ${cleanTo} not permitted for account=${account.systemId}`);
        return {
          success: false,
          errorCode: smpp.ESME_RINVDSTADR,
          reason: `Destination '${cleanTo}' is not permitted for this SMPP account`,
        };
      }
    }

    // 3. Daily Message Limit Quota Check
    const today = new Date();
    today.setUTCHours(0, 0, 0, 0);

    if (account.dailyMessageLimit && account.dailyMessageLimit > 0n) {
      const todayUsage = await prisma.customerSmppUsage.findUnique({
        where: {
          smppAccountId_usageDate: {
            smppAccountId: account.id,
            usageDate: today,
          },
        },
      });

      if (todayUsage && BigInt(todayUsage.totalSubmitted) >= account.dailyMessageLimit) {
        return {
          success: false,
          errorCode: smpp.ESME_RTHROTTLED,
          reason: "Daily SMPP message limit reached",
        };
      }
    }

    // 4. Sender ID Resolution & Authorization
    const rawSender = (params.sourceAddr || "").trim();

    // Check sender format validity if provided (alphanumeric 1-16 chars or numeric digits 3-16 chars)
    const isNumeric = rawSender.length > 0 && /^\+?[0-9]{3,16}$/.test(rawSender);
    const isAlphanumeric = rawSender.length > 0 && /^[A-Za-z0-9 _.-]{1,16}$/.test(rawSender);

    if (rawSender && !isNumeric && !isAlphanumeric) {
      console.warn(`[SMPP][${correlationId}] Malformed sender ID rejected: '${rawSender}'`);
      return {
        success: false,
        errorCode: smpp.ESME_RINVSRCADR, // 0x0A (10)
        reason: `Sender ID '${rawSender}' format is invalid (must be 1-16 alphanumeric characters or 3-16 digits)`,
      };
    }

    // A. Check account-level explicit sender ID whitelist (if CustomerSmppSenderId configured)
    if (account.senderIds && account.senderIds.length > 0) {
      if (!rawSender) {
        console.warn(`[SMPP][${correlationId}] Empty source address rejected: account ${account.systemId} requires approved sender ID`);
        return {
          success: false,
          errorCode: smpp.ESME_RINVSRCADR, // 10
          reason: "Source address is required when SMPP account has restricted allowed sender IDs",
        };
      }

      const cleanReq = rawSender.toUpperCase();
      const cleanReqDigits = rawSender.replace(/[^0-9]/g, "");

      const isApprovedOnAccount = account.senderIds.some((s) => {
        if (s.status !== "APPROVED") return false;
        const cleanApproved = s.senderId.trim().toUpperCase();
        if (cleanApproved === cleanReq) return true;
        const approvedDigits = cleanApproved.replace(/[^0-9]/g, "");
        if (cleanReqDigits && approvedDigits && approvedDigits === cleanReqDigits) return true;
        return false;
      });

      if (!isApprovedOnAccount) {
        console.warn(`[SMPP][${correlationId}] Sender ID '${rawSender}' not authorized on account ${account.systemId}`);
        return {
          success: false,
          errorCode: smpp.ESME_RINVSRCADR, // 10
          reason: `Sender ID '${rawSender}' is not authorized for this SMPP account`,
        };
      }
    }

    // B. Check customer-level assigned sender IDs (SenderIdCustomerAssignment)
    const customerAssignments = await prisma.senderIdCustomerAssignment.findMany({
      where: {
        customerId: account.customerId,
        assignmentStatus: "ACTIVE",
      },
      include: {
        senderId: true,
      },
    });

    let effectiveSender = rawSender;
    let selectedSenderRecordId: string | null = null;
    let selectedSenderString: string | null = null;

    if (customerAssignments.length > 0) {
      // Customer has specific registered & approved sender IDs
      if (rawSender) {
        const cleanReq = rawSender.toUpperCase();
        const cleanReqDigits = rawSender.replace(/[^0-9]/g, "");

        const matchedAssignment = customerAssignments.find((a) => {
          const sid = a.senderId;
          if (sid.deletedAt !== null) return false;
          if (sid.operationalStatus !== "ACTIVE" || sid.approvalStatus !== "APPROVED") return false;
          if (sid.expiryDate && new Date(sid.expiryDate).getTime() < Date.now()) return false;

          const cleanAssigned = sid.senderId.trim().toUpperCase();
          if (cleanAssigned === cleanReq) return true;
          const assignedDigits = cleanAssigned.replace(/[^0-9]/g, "");
          if (cleanReqDigits && assignedDigits && assignedDigits === cleanReqDigits) return true;
          return false;
        });

        if (matchedAssignment) {
          effectiveSender = matchedAssignment.senderId.senderId;
          selectedSenderString = matchedAssignment.senderId.senderId;
          selectedSenderRecordId = matchedAssignment.senderId.id;
        } else {
          // Check shared platform pool (unassigned to any specific customer)
          const platformSender = await prisma.senderId.findFirst({
            where: {
              senderId: { equals: rawSender, mode: "insensitive" },
              operationalStatus: "ACTIVE",
              approvalStatus: "APPROVED",
              deletedAt: null,
              customerAssignments: { none: {} },
            },
          });

          if (platformSender) {
            effectiveSender = platformSender.senderId;
            selectedSenderString = platformSender.senderId;
            selectedSenderRecordId = platformSender.id;
          } else if (isNumeric || params.sourceAddrTon === 1 || params.sourceAddrTon === 2) {
            // Check if this numeric CLI is suspended/blacklisted
            const blockedSender = await prisma.senderId.findFirst({
              where: {
                senderId: { equals: rawSender, mode: "insensitive" },
                OR: [
                  { operationalStatus: "SUSPENDED" },
                  { approvalStatus: "REJECTED" },
                  { approvalStatus: "SUSPENDED" },
                ],
                deletedAt: null,
              },
            });

            if (blockedSender) {
              console.warn(`[SMPP][${correlationId}] Numeric sender ID '${rawSender}' is suspended/blocked`);
              return {
                success: false,
                errorCode: smpp.ESME_RINVSRCADR,
                reason: `Sender ID '${rawSender}' is suspended or blocked`,
              };
            }

            // Valid numeric CLI (MSISDN / E.164 phone number) permitted for wholesale switching
            effectiveSender = rawSender;
            selectedSenderString = rawSender;
          } else {
            console.warn(`[SMPP][${correlationId}] Sender ID '${rawSender}' not authorized for customer ${account.customer.displayName}`);
            return {
              success: false,
              errorCode: smpp.ESME_RINVSRCADR, // 10
              reason: `Sender ID '${rawSender}' is not authorized or approved for this customer`,
            };
          }
        }
      } else {
        // No sender requested; default to first eligible assigned sender ID
        const firstEligible = customerAssignments.find(
          (a) => a.senderId.operationalStatus === "ACTIVE" && a.senderId.approvalStatus === "APPROVED"
        );
        if (firstEligible) {
          effectiveSender = firstEligible.senderId.senderId;
          selectedSenderString = firstEligible.senderId.senderId;
          selectedSenderRecordId = firstEligible.senderId.id;
        }
      }
    } else {
      // Customer has NO explicit assigned sender IDs restriction (open wholesale ingress)
      // Verify that rawSender (if provided) is not suspended or blacklisted
      if (rawSender) {
        const blockedSender = await prisma.senderId.findFirst({
          where: {
            senderId: { equals: rawSender, mode: "insensitive" },
            OR: [
              { operationalStatus: "SUSPENDED" },
              { approvalStatus: "REJECTED" },
              { approvalStatus: "SUSPENDED" },
            ],
            deletedAt: null,
          },
        });

        if (blockedSender) {
          console.warn(`[SMPP][${correlationId}] Sender ID '${rawSender}' is suspended or rejected`);
          return {
            success: false,
            errorCode: smpp.ESME_RINVSRCADR, // 10
            reason: `Sender ID '${rawSender}' is suspended or rejected`,
          };
        }

        // Try to match a known sender record if exists
        const knownSender = await prisma.senderId.findFirst({
          where: {
            senderId: { equals: rawSender, mode: "insensitive" },
            operationalStatus: "ACTIVE",
            approvalStatus: "APPROVED",
            deletedAt: null,
          },
        });
        if (knownSender) {
          selectedSenderRecordId = knownSender.id;
          selectedSenderString = knownSender.senderId;
        }
        effectiveSender = rawSender;
      }
    }

    // Final fallback if effectiveSender is still empty
    if (!effectiveSender) {
      effectiveSender = account.customer.displayName || "WEBSTUDIOSMS";
    }

    console.log(`[SMPP][${correlationId}] Sender ID resolved: requested='${rawSender}' -> effective='${effectiveSender}'`);

    // 5. Calculate SMS Segments & Encoding
    const isUnicode = params.dataCoding === 8 || /[^\u0000-\u007F]/.test(cleanMessage);
    const segmentLength = isUnicode ? 70 : 160;
    const smsCount = Math.ceil(cleanMessage.length / segmentLength) || 1;

    // 6. Rate Calculation & Customer Wallet Balance Check
    let matchedPrefix = "DEFAULT";
    if (cleanTo.startsWith("880")) matchedPrefix = "880";
    else if (cleanTo.startsWith("977")) matchedPrefix = "977";
    else if (cleanTo.startsWith("91")) matchedPrefix = "91";
    else if (cleanTo.startsWith("1")) matchedPrefix = "1";

    const customRate = await prisma.customerRate.findFirst({
      where: {
        customerId: account.customerId,
        prefix: matchedPrefix,
      },
    });

    const ratePerSms = customRate ? Number(customRate.rate) : matchedPrefix === "880" ? 0.35 : 0.01;
    const totalCharge = ratePerSms * smsCount;

    const wallet = await prisma.customerWallet.findUnique({
      where: { customerId: account.customerId },
    });

    const currentBalance = wallet ? Number(wallet.balance) : 0;
    const creditLimit = Number(account.customer.creditLimit || 0);
    const availableFunds = currentBalance + creditLimit;

    if (totalCharge > 0 && availableFunds < totalCharge) {
      console.warn(`[SMPP][${correlationId}] Insufficient balance: required=${totalCharge.toFixed(4)}, available=${availableFunds.toFixed(4)}`);
      return {
        success: false,
        errorCode: smpp.ESME_RPROHIBITED, // 0x101 (257) - Insufficient funds/prohibited
        reason: `Insufficient wallet balance or credit limit. Required: ${totalCharge.toFixed(4)}, Available: ${availableFunds.toFixed(4)}`,
      };
    }

    // 7. Generate Internal Unique Message ID
    const messageId = `WS-MSG-${Date.now().toString(36).toUpperCase()}-${crypto
      .randomBytes(4)
      .toString("hex")
      .toUpperCase()}`;

    // 8. Switching & Carrier Route Selection
    const destResolution = await destinationResolverService.resolve(cleanTo);
    const routeSim = await routingEngineService.simulate({
      messageId,
      destinationNumber: cleanTo,
      customerId: account.customerId,
      senderId: effectiveSender,
      messageCategory: "TRANSACTIONAL",
      mcc: params.networkMetadata?.mcc ?? null,
      mnc: params.networkMetadata?.mnc ?? null,
      operatorName: params.networkMetadata?.operatorName ?? null,
      metadataSource: params.networkMetadata?.metadataSource ?? (destResolution.prefixMatched ? "PREFIX_ESTIMATE" : "NONE"),
      metadataStatus: params.networkMetadata?.metadataStatus ?? "PREFIX_ESTIMATE",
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
      return {
        success: false,
        errorCode: 0x00000058,
        reason: "Daily SMS limit reached for all active suppliers",
      };
    }

    let selectedSupplier = eligibleSuppliers.find((s) => s.id === routeSim.selectedSupplier?.supplierId);
    if (!selectedSupplier) {
      selectedSupplier = eligibleSuppliers.find((s) =>
        s.supportedDestinations.some((d) => cleanTo.startsWith(d.replace("*", "")))
      );
    }
    if (!selectedSupplier && eligibleSuppliers.length > 0) {
      selectedSupplier = eligibleSuppliers[0];
    }

    let supplierFacingSender = effectiveSender;
    if (selectedSupplier?.defaultSenderId) {
      supplierFacingSender = selectedSupplier.defaultSenderId;
    }

    // Resolve customer intelligent retry enrollment & policy (non-enrolled customers stay on standard flow)
    const retryPolicy = await dlrPolicyService.resolveEffectivePolicy(
      account.customerId,
      (destResolution as any).mobileCountryId || null,
      (destResolution as any).mobileNetworkId || null
    );

    // 9. Atomic Transaction: Record CustomerMessage, Deduct Wallet, Update SMPP Usage
    await prisma.$transaction(async (tx) => {
      await tx.customerMessage.create({
        data: {
          customerId: account.customerId,
          messageId,
          recipient: cleanTo,
          senderId: supplierFacingSender,
          originalSenderId: rawSender || effectiveSender,
          selectedSenderId: selectedSenderString || effectiveSender,
          senderIdRecordId: selectedSenderRecordId,
          content: cleanMessage,
          smsCount,
          encoding: isUnicode ? "UNICODE" : "GSM",
          status: "ACCEPTED",
          rate: totalCharge,
          cost: selectedSupplier ? 0.005 : 0.0,
          supplierId: selectedSupplier?.id || null,
          supplierStatus: "QUEUED",
          routeId: routeSim.selectedRule?.id || null,
          routeGroupId: routeSim.selectedRouteGroup?.id || null,
          mcc: destResolution.mcc,
          mnc: destResolution.mnc || null,
          operatorName: destResolution.operatorName || null,
          countryIso: destResolution.countryName || null,
          intelligentRetryEnabled: retryPolicy.enrolled,
          logicalStatus: retryPolicy.enrolled ? "ENROUTE" : null,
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

      if (wallet && totalCharge > 0 && availableFunds >= totalCharge) {
        const newBalance = currentBalance - totalCharge;
        await tx.customerWallet.update({
          where: { id: wallet.id },
          data: { balance: newBalance },
        });

        await tx.customerWalletTransaction.create({
          data: {
            customerId: account.customerId,
            walletId: wallet.id,
            type: "SMS_DEDUCTION",
            amount: totalCharge,
            currency: wallet.currency,
            balanceBefore: currentBalance,
            balanceAfter: newBalance,
            referenceId: messageId,
            description: `SMPP dispatch to ${cleanTo} (${smsCount} segment${smsCount > 1 ? "s" : ""})`,
          },
        });
      }

      await tx.customerSmppUsage.upsert({
        where: {
          smppAccountId_usageDate: {
            smppAccountId: account.id,
            usageDate: today,
          },
        },
        update: {
          totalSubmitted: { increment: 1 },
          totalAccepted: { increment: 1 },
        },
        create: {
          smppAccountId: account.id,
          usageDate: today,
          totalSubmitted: 1,
          totalAccepted: 1,
        },
      });
    });

    // 10. Asynchronous Upstream Carrier Dispatch (Non-blocking submit_sm_resp acknowledgment)
    if (selectedSupplier && selectedSupplier.apiBaseUrl) {
      const apiBaseUrl = selectedSupplier.apiBaseUrl;
      const supplierCode = selectedSupplier.code;
      const supplierMetadata = selectedSupplier.metadata;
      const supplierId = selectedSupplier.id;
      const supplierName = selectedSupplier.name;
      let username: string | undefined = undefined;
      let apiKey: string | undefined = undefined;
      let password: string | undefined = undefined;

      for (const cred of selectedSupplier.credentials || []) {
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

      const credentials = {
        username,
        apiKey,
        password,
      };
      const adapter = getSupplierAdapter(supplierCode, supplierMetadata);

      (async () => {
        const dispatchStart = Date.now();
        try {
          const dispatchRes = await adapter.sendSms(apiBaseUrl, credentials, {
            to: cleanTo,
            content: cleanMessage,
            senderId: supplierFacingSender,
            templateId: (supplierMetadata as any)?.authTemplateId,
          });

          const dispatchLatencyMs = Date.now() - dispatchStart;
          if (dispatchRes.success) {
            const supMsgId = dispatchRes.supplierMessageId || `SUP-${Date.now()}`;
            const isBulkSmsBd = isBulkSmsBdSupplier(supplierCode, supplierMetadata, supplierName);
            const now = new Date();
            const updatedMsg = await prisma.customerMessage.update({
              where: { messageId },
              data: {
                status: isBulkSmsBd ? "DELIVERED" : "SUBMITTED",
                supplierMessageId: supMsgId,
                supplierStatus: isBulkSmsBd ? "DELIVRD" : "SUBMITTED_TO_CARRIER",
                ...(isBulkSmsBd ? { dlrStatus: "DELIVRD", dlrTimestamp: now } : {}),
              },
            });

            await prisma.supplierAttempt.create({
              data: {
                messageId: updatedMsg.id,
                supplierId: supplierId,
                routeId: routeSim.selectedRule?.id || null,
                routeGroupId: routeSim.selectedRouteGroup?.id || null,
                attemptNumber: 1,
                requestPayload: JSON.stringify({ to: cleanTo, sender: supplierFacingSender, segments: smsCount }),
                responsePayload: JSON.stringify({
                  supplierMessageId: supMsgId,
                  status: isBulkSmsBd ? "DELIVRD" : "SUBMITTED_TO_CARRIER",
                }),
                statusCode: 200,
                status: "SUCCESS",
                supplierMessageId: supMsgId,
                latencyMs: dispatchLatencyMs,
                cost: 0.005,
              },
            });

            if (isBulkSmsBd) {
              if (retryPolicy.enrolled) {
                await dlrRetryEngine
                  .ingestSupplierDlr({
                    supplierId,
                    messageId,
                    supplierMessageId: supMsgId,
                    rawStatus: "DELIVRD",
                    rawPayload: { supplierMessageId: supMsgId, status: "DELIVRD" },
                  })
                  .catch(() => {});
              } else {
                const sentDlr = await smppService
                  .dispatchDlr({
                    messageId,
                    recipient: cleanTo,
                    status: "DELIVERED",
                    submittedAt: updatedMsg.createdAt,
                    deliveredAt: now,
                  })
                  .catch(() => false);
                if (sentDlr) {
                  await prisma.customerMessage
                    .update({ where: { id: updatedMsg.id }, data: { webhookSent: true } })
                    .catch(() => {});
                }
              }
            }
          } else {
            const failedStatusLabel = dispatchRes?.errorMessage
              ? `REJECTED (${dispatchRes.errorMessage.slice(0, 100)})`
              : "REJECTED_BY_CARRIER";
            const failedMsg = await prisma.customerMessage.update({
              where: { messageId },
              data: {
                status: "FAILED",
                supplierStatus: failedStatusLabel,
              },
            });
            await prisma.supplierAttempt.create({
              data: {
                messageId: failedMsg.id,
                supplierId: supplierId,
                routeId: routeSim.selectedRule?.id || null,
                routeGroupId: routeSim.selectedRouteGroup?.id || null,
                attemptNumber: 1,
                requestPayload: JSON.stringify({ to: cleanTo, sender: supplierFacingSender, segments: smsCount }),
                responsePayload: JSON.stringify(dispatchRes?.rawResponse || { error: dispatchRes?.errorMessage || "Rejected by carrier" }),
                statusCode: dispatchRes?.statusCode || 502,
                status: "FAILED",
                errorMessage: dispatchRes?.errorMessage || "Rejected by carrier",
                latencyMs: dispatchLatencyMs,
                cost: 0,
              },
            });
            if (retryPolicy.enrolled) {
              await dlrRetryEngine
                .ingestSupplierDlr({
                  supplierId,
                  messageId,
                  rawStatus: "REJECTED_BY_CARRIER",
                  rawErrorCode: `HTTP_${dispatchRes?.statusCode || 502}`,
                  rawPayload: dispatchRes?.rawResponse || { error: dispatchRes?.errorMessage },
                })
                .catch(() => {});
            }
          }
        } catch (err: any) {
          console.error(`[SMPP] Carrier dispatch error (${supplierName}):`, err.message);
          if (retryPolicy.enrolled) {
            await dlrRetryEngine
              .ingestSupplierDlr({
                supplierId,
                messageId,
                rawStatus: "SUBMISSION_UNKNOWN",
                rawErrorCode: "TIMEOUT",
                isSubmissionTimeout: true,
                rawPayload: { error: err?.message },
              })
              .catch(() => {});
          }
        }
      })();
    }

    return {
      success: true,
      messageId,
    };
  },

  /**
   * Dispatch Delivery Receipt (DLR) to active customer SMPP session via deliver_sm
   */
  async dispatchDlr(params: {
    messageId: string;
    recipient: string;
    status: "DELIVERED" | "UNDELIVERED" | "EXPIRED" | "FAILED" | "REJECTED";
    submittedAt?: Date;
    deliveredAt?: Date;
    errorCode?: string;
  }): Promise<boolean> {
    const msg = await prisma.customerMessage.findUnique({
      where: { messageId: params.messageId },
      include: { customer: true },
    });

    if (!msg) return false;

    const now = params.deliveredAt || new Date();
    const subDate = params.submittedAt || msg.createdAt;

    const formatSmppDate = (d: Date) => {
      const yy = String(d.getUTCFullYear()).slice(-2);
      const mm = String(d.getUTCMonth() + 1).padStart(2, "0");
      const dd = String(d.getUTCDate()).padStart(2, "0");
      const hh = String(d.getUTCHours()).padStart(2, "0");
      const min = String(d.getUTCMinutes()).padStart(2, "0");
      return `${yy}${mm}${dd}${hh}${min}`;
    };

    const statMap: Record<string, string> = {
      DELIVERED: "DELIVRD",
      UNDELIVERED: "UNDELIV",
      EXPIRED: "EXPIRED",
      FAILED: "FAILED",
      REJECTED: "REJECTD",
    };

    const smppStat = statMap[params.status] || "UNKNOWN";
    const errCode = params.errorCode || "000";
    const textSnippet = msg.content.slice(0, 20).replace(/[\r\n]/g, " ");

    const receipt = `id:${params.messageId} sub:001 dlvrd:001 submit date:${formatSmppDate(
      subDate
    )} done date:${formatSmppDate(now)} stat:${smppStat} err:${errCode} text:${textSnippet}`;

    const activeSession = smppSessionManager.findDlrSession(msg.customerId);
    if (!activeSession) {
      return false;
    }

    try {
      activeSession.session.deliver_sm({
        source_addr: msg.recipient,
        destination_addr: msg.senderId,
        esm_class: 0x04,
        short_message: receipt,
        receipted_message_id: params.messageId,
        message_state: params.status === "DELIVERED" ? 2 : 5,
      });

      const today = new Date();
      today.setUTCHours(0, 0, 0, 0);
      await prisma.customerSmppUsage.updateMany({
        where: {
          smppAccountId: activeSession.smppAccountId,
          usageDate: today,
        },
        data: {
          totalDelivered: { increment: params.status === "DELIVERED" ? 1 : 0 },
          totalFailed: { increment: params.status !== "DELIVERED" ? 1 : 0 },
        },
      }).catch(() => {});

      return true;
    } catch (err: any) {
      console.error(`[SMPP] Failed to send deliver_sm for message ${params.messageId}:`, err.message);
      return false;
    }
  },
};
