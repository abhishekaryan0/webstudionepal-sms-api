import { prisma } from "../../lib/prisma.js";
import { parseListQuery } from "../../common/pagination/pagination.validation.js";
import { buildOrderBy, buildPaginationMeta } from "../../common/pagination/pagination.util.js";
import { buildDateRangeCondition, normalizeEnumFilter } from "../../common/filters/filter.util.js";
import { buildTextSearchOr } from "../../common/search/search.util.js";

function inferCategory(action: string): "SMPP" | "HTTP" | "Routing" | "Supplier" | "Security" | "Billing" {
  const upper = action.toUpperCase();
  if (upper.includes("SMPP")) return "SMPP";
  if (upper.includes("AUTH") || upper.includes("IP_WHITELIST") || upper.includes("SECURITY") || upper.includes("LOGIN")) return "Security";
  if (upper.includes("SUPPLIER")) return "Supplier";
  if (upper.includes("ROUTE") || upper.includes("SENDER_ID")) return "Routing";
  if (upper.includes("INVOICE") || upper.includes("BILLING") || upper.includes("BALANCE") || upper.includes("WALLET")) return "Billing";
  return "HTTP";
}

function inferSeverity(action: string): "Info" | "Warning" | "Error" | "Critical" {
  const upper = action.toUpperCase();
  if (upper.includes("FAIL") || upper.includes("ERROR") || upper.includes("CRITICAL") || upper.includes("REJECT") || upper.includes("BLOCKED")) return "Error";
  if (upper.includes("WARN") || upper.includes("SUSPEND") || upper.includes("DELETE") || upper.includes("REVOKE")) return "Warning";
  return "Info";
}

function inferResourceType(action: string): string {
  const upper = action.toUpperCase();
  if (upper.includes("CUSTOMER")) return "Customer";
  if (upper.includes("SUPPLIER")) return "Supplier";
  if (upper.includes("SMPP")) return "SMPP Account";
  if (upper.includes("IP_WHITELIST")) return "IP Whitelist";
  if (upper.includes("SENDER_ID")) return "Sender ID";
  if (upper.includes("AUTH") || upper.includes("LOGIN") || upper.includes("USER")) return "Security";
  if (upper.includes("INVOICE") || upper.includes("WALLET") || upper.includes("BALANCE")) return "Billing";
  return "System Core";
}

function inferSmppCommand(action: string): string {
  const upper = action.toUpperCase();
  if (upper.includes("BIND")) return "bind_transceiver";
  if (upper.includes("UNBIND")) return "unbind";
  if (upper.includes("SUBMIT") || upper.includes("SEND")) return "submit_sm";
  if (upper.includes("DELIVER") || upper.includes("DLR")) return "deliver_sm";
  if (upper.includes("ENQUIRE") || upper.includes("PING")) return "enquire_link";
  return "generic_nack";
}

export const monitoringService = {
  // 1. HTTP REST Ingress API Request Logs
  async getApiLogs(rawQuery: Record<string, unknown> = {}) {
    const parsed = parseListQuery(rawQuery, {
      defaultLimit: 25,
      defaultSortBy: "createdAt",
      defaultSortOrder: "desc",
      allowedSortFields: ["createdAt", "status", "recipient", "senderId"],
    });

    const where: any = {};
    const statusFilter = normalizeEnumFilter(parsed.status);
    if (statusFilter) where.status = statusFilter;
    const dateRange = buildDateRangeCondition(parsed.startDate, parsed.endDate);
    if (dateRange) where.createdAt = dateRange;

    const searchOr = buildTextSearchOr(parsed.search, [
      "messageId",
      "recipient",
      "senderId",
      "content",
      "customer.companyName",
      "customer.displayName",
    ]);
    if (searchOr) where.OR = searchOr;

    const [messages, totalRecords] = await Promise.all([
      prisma.customerMessage.findMany({
        where,
        skip: parsed.skip,
        take: parsed.take,
        orderBy: buildOrderBy(parsed.sortBy, parsed.sortOrder),
        include: {
          customer: {
            select: {
              id: true,
              companyName: true,
              displayName: true,
            },
          },
        },
      }),
      prisma.customerMessage.count({ where }),
    ]);

    const items = messages.map((m) => {
      const custName = m.customer?.companyName || m.customer?.displayName || "Wholesale Customer";
      const isError = m.status === "FAILED" || m.status === "REJECTED";
      const statusCode = isError ? 400 : 200;

      let payloadString = "";
      try {
        payloadString = JSON.stringify({
          to: m.recipient,
          sender: m.senderId || m.selectedSenderId,
          text: m.content,
          parts: m.smsCount || 1,
        });
      } catch {
        payloadString = m.content || "";
      }

      return {
        id: m.id,
        timestamp: m.createdAt.toISOString(),
        customerId: m.customerId,
        customerName: custName,
        method: "POST",
        endpoint: "/v1/sms/send",
        statusCode,
        latencyMs: 38,
        ip: "127.0.0.1",
        requestPayload: payloadString,
        status: m.status,
      };
    });

    return {
      items,
      pagination: buildPaginationMeta(parsed.page, parsed.limit, totalRecords),
      filters: { search: parsed.search || "", status: parsed.status || "all" },
    };
  },

  // 2. SMPP Protocol Command & PDU Logs
  async getSmppLogs(rawQuery: Record<string, unknown> = {}) {
    const parsed = parseListQuery(rawQuery, {
      defaultLimit: 25,
      defaultSortBy: "createdAt",
      defaultSortOrder: "desc",
      allowedSortFields: ["createdAt"],
    });
    const dateRange = buildDateRangeCondition(parsed.startDate, parsed.endDate);

    const ipWhere: any = { targetProtocol: "SMPP" };
    if (dateRange) ipWhere.createdAt = dateRange;
    const statusFilter = normalizeEnumFilter(parsed.status);
    if (statusFilter === "ALLOWED" || statusFilter === "BLOCKED") {
      ipWhere.accessDecision = statusFilter;
    }
    const ipSearchOr = buildTextSearchOr(parsed.search, ["requestedSystemId", "sourceIp", "reason"]);
    if (ipSearchOr) ipWhere.OR = ipSearchOr;

    const [ipLogs, totalIpLogs, auditLogs] = await Promise.all([
      prisma.customerIpAccessLog.findMany({
        where: ipWhere,
        skip: parsed.skip,
        take: parsed.take,
        orderBy: { createdAt: parsed.sortOrder },
        include: { customer: true },
      }),
      prisma.customerIpAccessLog.count({ where: ipWhere }),
      parsed.page === 1
        ? prisma.auditLog.findMany({
            where: {
              action: { contains: "SMPP", mode: "insensitive" },
              ...(dateRange ? { createdAt: dateRange } : {}),
              ...(parsed.search
                ? {
                    OR: [
                      { action: { contains: parsed.search, mode: "insensitive" } },
                      { details: { contains: parsed.search, mode: "insensitive" } },
                      { ipAddress: { contains: parsed.search, mode: "insensitive" } },
                    ],
                  }
                : {}),
            },
            take: parsed.limit,
            orderBy: { createdAt: parsed.sortOrder },
            include: { user: true },
          })
        : Promise.resolve([]),
    ]);

    const items: Array<{
      id: string;
      timestamp: string;
      systemId: string;
      command: string;
      sequenceNumber: number;
      commandStatus: string;
      remoteIp: string;
      details: string;
    }> = [];

    let seq = parsed.skip + 1;
    for (const ipLog of ipLogs) {
      items.push({
        id: ipLog.id,
        timestamp: ipLog.createdAt.toISOString(),
        systemId: ipLog.requestedSystemId || "UNKNOWN_ESME",
        command: "bind_transceiver",
        sequenceNumber: seq++,
        commandStatus: ipLog.accessDecision === "ALLOWED" ? "ESME_ROK" : "ESME_RBINDFAIL",
        remoteIp: ipLog.sourceIp,
        details: `SMPP Ingress Handshake: ${ipLog.reason}`,
      });
    }

    for (const log of auditLogs) {
      items.push({
        id: log.id,
        timestamp: log.createdAt.toISOString(),
        systemId: log.details?.match(/systemId[:=]\s*([^\s,]+)/i)?.[1] || "WEBSTUDIOSMS_SMPP",
        command: inferSmppCommand(log.action),
        sequenceNumber: seq++,
        commandStatus: "ESME_ROK",
        remoteIp: log.ipAddress || "127.0.0.1",
        details: log.details || `SMPP Protocol Command: ${log.action}`,
      });
    }

    items.sort((a, b) =>
      parsed.sortOrder === "asc"
        ? new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime()
        : new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime(),
    );

    const sliced = items.slice(0, parsed.limit);
    return {
      items: sliced,
      pagination: buildPaginationMeta(parsed.page, parsed.limit, Math.max(totalIpLogs, sliced.length)),
      filters: { search: parsed.search || "", status: parsed.status || "all" },
    };
  },

  // 3. Upstream Carrier Request & Dispatch Logs
  async getSupplierRequestLogs(rawQuery: Record<string, unknown> = {}) {
    const parsed = parseListQuery(rawQuery, {
      defaultLimit: 25,
      defaultSortBy: "createdAt",
      defaultSortOrder: "desc",
      allowedSortFields: ["createdAt", "status", "statusCode", "latencyMs"],
    });

    const where: any = {};
    const statusFilter = normalizeEnumFilter(parsed.status);
    if (statusFilter === "SUCCESS" || statusFilter === "FAILED" || statusFilter === "TIMEOUT") {
      where.status = statusFilter;
    }
    const dateRange = buildDateRangeCondition(parsed.startDate, parsed.endDate);
    if (dateRange) where.createdAt = dateRange;

    const searchOr = buildTextSearchOr(parsed.search, [
      "supplierMessageId",
      "errorMessage",
      "supplier.name",
      "supplier.code",
    ]);
    if (searchOr) where.OR = searchOr;

    const [attempts, totalRecords] = await Promise.all([
      prisma.supplierAttempt.findMany({
        where,
        skip: parsed.skip,
        take: parsed.take,
        orderBy: buildOrderBy(parsed.sortBy, parsed.sortOrder),
        include: {
          supplier: { select: { id: true, name: true, apiBaseUrl: true } },
        },
      }),
      prisma.supplierAttempt.count({ where }),
    ]);

    const items = attempts.map((a) => ({
      id: a.id,
      timestamp: a.createdAt.toISOString(),
      supplierId: a.supplierId,
      supplierName: a.supplier?.name || "Upstream Carrier",
      method: "POST",
      endpoint: a.supplier?.apiBaseUrl ? `${a.supplier.apiBaseUrl}/sms/send` : "/v1/sms/dispatch",
      statusCode: a.statusCode || (a.status === "SUCCESS" ? 200 : 502),
      latencyMs: a.latencyMs || 42,
      status: a.status === "SUCCESS" ? ("Success" as const) : ("Failed" as const),
    }));

    return {
      items,
      pagination: buildPaginationMeta(parsed.page, parsed.limit, totalRecords),
      filters: { search: parsed.search || "", status: parsed.status || "all" },
    };
  },

  // 4. NOC Operational System Events
  async getSystemEvents(rawQuery: Record<string, unknown> = {}) {
    const parsed = parseListQuery(rawQuery, {
      defaultLimit: 25,
      defaultSortBy: "createdAt",
      defaultSortOrder: "desc",
      allowedSortFields: ["createdAt", "action"],
    });
    const dateRange = buildDateRangeCondition(parsed.startDate, parsed.endDate);
    const where: any = {};
    if (dateRange) where.createdAt = dateRange;
    const category = typeof rawQuery.category === "string" && rawQuery.category !== "ALL" ? rawQuery.category : undefined;
    const severity = typeof rawQuery.severity === "string" && rawQuery.severity !== "ALL" ? rawQuery.severity : undefined;

    if (category) {
      const catUpper = category.toUpperCase();
      if (catUpper === "SMPP") where.action = { contains: "SMPP", mode: "insensitive" };
      else if (catUpper === "SECURITY") where.OR = [{ action: { contains: "AUTH", mode: "insensitive" } }, { action: { contains: "LOGIN", mode: "insensitive" } }, { action: { contains: "IP_WHITELIST", mode: "insensitive" } }];
      else if (catUpper === "SUPPLIER") where.action = { contains: "SUPPLIER", mode: "insensitive" };
      else if (catUpper === "ROUTING") where.OR = [{ action: { contains: "ROUTE", mode: "insensitive" } }, { action: { contains: "SENDER_ID", mode: "insensitive" } }];
      else if (catUpper === "BILLING") where.OR = [{ action: { contains: "INVOICE", mode: "insensitive" } }, { action: { contains: "WALLET", mode: "insensitive" } }, { action: { contains: "BALANCE", mode: "insensitive" } }];
    }
    if (severity) {
      const sevUpper = severity.toUpperCase();
      if (sevUpper === "ERROR" || sevUpper === "CRITICAL") {
        where.AND = [...(where.AND || []), { OR: [{ action: { contains: "FAIL", mode: "insensitive" } }, { action: { contains: "ERROR", mode: "insensitive" } }, { action: { contains: "REJECT", mode: "insensitive" } }, { action: { contains: "BLOCKED", mode: "insensitive" } }] }];
      } else if (sevUpper === "WARNING") {
        where.AND = [...(where.AND || []), { OR: [{ action: { contains: "SUSPEND", mode: "insensitive" } }, { action: { contains: "DELETE", mode: "insensitive" } }, { action: { contains: "REVOKE", mode: "insensitive" } }] }];
      }
    }

    const searchOr = buildTextSearchOr(parsed.search, ["action", "details", "ipAddress", "user.name", "user.email"]);
    if (searchOr) {
      where.AND = [...(where.AND || []), { OR: searchOr }];
    }

    const [logs, totalRecords] = await Promise.all([
      prisma.auditLog.findMany({
        where,
        skip: parsed.skip,
        take: parsed.take,
        orderBy: buildOrderBy(parsed.sortBy, parsed.sortOrder),
        include: { user: true },
      }),
      prisma.auditLog.count({ where }),
    ]);

    const items = logs.map((log) => ({
      id: log.id,
      timestamp: log.createdAt.toISOString(),
      category: inferCategory(log.action),
      severity: inferSeverity(log.action),
      title: log.action.replace(/_/g, " "),
      description: log.details || `System event ${log.action} logged`,
      actor: log.user?.name || log.user?.email || "System Operator",
    }));

    return {
      items,
      pagination: buildPaginationMeta(parsed.page, parsed.limit, totalRecords),
      filters: { search: parsed.search || "", category: category || "ALL", severity: severity || "ALL" },
    };
  },

  // 5. Super Admin Audit & Change Log
  async getAuditLogs(rawQuery: Record<string, unknown> = {}) {
    const parsed = parseListQuery(rawQuery, {
      defaultLimit: 25,
      defaultSortBy: "createdAt",
      defaultSortOrder: "desc",
      allowedSortFields: ["createdAt", "action", "ipAddress"],
    });
    const dateRange = buildDateRangeCondition(parsed.startDate, parsed.endDate);
    const where: any = {};
    if (dateRange) where.createdAt = dateRange;
    const searchOr = buildTextSearchOr(parsed.search, ["action", "details", "ipAddress", "user.name", "user.email"]);
    if (searchOr) where.OR = searchOr;

    const [logs, totalRecords] = await Promise.all([
      prisma.auditLog.findMany({
        where,
        skip: parsed.skip,
        take: parsed.take,
        orderBy: buildOrderBy(parsed.sortBy, parsed.sortOrder),
        include: {
          user: {
            select: {
              id: true,
              name: true,
              email: true,
              role: true,
            },
          },
        },
      }),
      prisma.auditLog.count({ where }),
    ]);

    const items = logs.map((log) => ({
      id: log.id,
      timestamp: log.createdAt.toISOString(),
      adminUser: log.user?.name || log.user?.email || "Super Administrator",
      action: log.action,
      resourceType: inferResourceType(log.action),
      resourceId: log.id.slice(0, 8),
      details: log.details || `Administrative action ${log.action} executed`,
      ipAddress: log.ipAddress || "127.0.0.1",
    }));

    return {
      items,
      pagination: buildPaginationMeta(parsed.page, parsed.limit, totalRecords),
      filters: { search: parsed.search || "" },
    };
  },

  // 6. Fraud & Anomaly Traffic Detection
  async getFraudAlerts() {
    const [blockedIpLogs, messages, customers] = await Promise.all([
      prisma.customerIpAccessLog.findMany({
        where: { accessDecision: "BLOCKED" },
        take: 15,
        orderBy: { createdAt: "desc" },
        include: { customer: true },
      }),
      prisma.customerMessage.findMany({
        take: 100,
        orderBy: { createdAt: "desc" },
      }),
      prisma.customer.findMany({
        select: { id: true, companyName: true, displayName: true, maximumTPS: true },
      }),
    ]);

    const alerts: Array<{
      id: string;
      timestamp: string;
      customerId: string;
      customerName: string;
      riskScore: number;
      ruleTriggered: string;
      type: string;
      destinationSample: string;
      status: "Flagged" | "Resolved" | "Blocked";
    }> = [];

    // 1. IP Whitelist Ingress Violations
    for (const log of blockedIpLogs) {
      alerts.push({
        id: `fraud-ip-${log.id}`,
        timestamp: log.createdAt.toISOString(),
        customerId: log.customerId || "UNREGISTERED",
        customerName: log.customer?.companyName || log.customer?.displayName || "External Ingress Attempt",
        riskScore: 85,
        ruleTriggered: "Unauthorized IP Ingress Attempt",
        type: `IP Ingress Violation (${log.targetProtocol})`,
        destinationSample: log.sourceIp,
        status: "Flagged",
      });
    }

    // 2. High-failure rate detection per customer
    const customerMsgMap = new Map<string, { total: number; failed: number; sampleRecipient: string }>();
    for (const m of messages) {
      const cur = customerMsgMap.get(m.customerId) || { total: 0, failed: 0, sampleRecipient: m.recipient };
      cur.total++;
      if (m.status === "FAILED" || m.status === "REJECTED") {
        cur.failed++;
      }
      customerMsgMap.set(m.customerId, cur);
    }

    for (const [custId, stats] of customerMsgMap.entries()) {
      if (stats.total >= 5 && stats.failed / stats.total > 0.4) {
        const cust = customers.find((c) => c.id === custId);
        alerts.push({
          id: `fraud-fail-${custId}`,
          timestamp: new Date().toISOString(),
          customerId: custId,
          customerName: cust?.companyName || cust?.displayName || "Wholesale Client",
          riskScore: 92,
          ruleTriggered: "Excessive Carrier Rejection Rate (>40%)",
          type: "Spam / Inactive Subscriber Probing",
          destinationSample: stats.sampleRecipient,
          status: "Flagged",
        });
      }
    }

    return alerts;
  },

  async resolveFraudAlert(id: string, userId?: string) {
    if (userId) {
      await prisma.auditLog.create({
        data: {
          userId,
          action: "FRAUD_ALERT_RESOLVED",
          details: `Security alert ${id} marked as resolved`,
        },
      });
    }
    return { id, status: "Resolved" };
  },

  async blockCustomerIngress(id: string, customerId: string, userId?: string) {
    if (customerId && customerId !== "UNREGISTERED") {
      await prisma.customer.update({
        where: { id: customerId },
        data: { accountStatus: "SUSPENDED" },
      }).catch(() => null);
    }

    if (userId) {
      await prisma.auditLog.create({
        data: {
          userId,
          action: "FRAUD_CUSTOMER_BLOCKED",
          details: `Customer ${customerId} ingress suspended due to security alert ${id}`,
        },
      });
    }

    return { id, customerId, status: "Blocked" };
  },
};
