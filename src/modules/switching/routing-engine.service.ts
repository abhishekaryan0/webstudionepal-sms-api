import { prisma } from "../../lib/prisma.js";
import { parseListQuery } from "../../common/pagination/pagination.validation.js";
import { buildOrderBy, buildPaginationMeta } from "../../common/pagination/pagination.util.js";
import { ApiError } from "../../utils/api-error.js";
import { logger } from "../../utils/logger.js";
import { destinationResolverService } from "./destination-resolver.service.js";
import { routeGroupService } from "./route-group.service.js";
import {
  OPERATOR_CONDITION_TYPE,
  RawRoutingConditionInput,
  validateAndNormalizeConditions,
  validateTargetReferences,
} from "./routing-validation.js";

export type NetworkMetadataSource =
  | "HLR_LOOKUP"
  | "MNP_LOOKUP"
  | "UPSTREAM_LOOKUP"
  | "TRUSTED_INTERNAL"
  | "SIMULATOR_MANUAL"
  | "PREFIX_ESTIMATE"
  | "NONE";

export type NetworkMetadataStatus = "VERIFIED" | "SIMULATED" | "UNVERIFIED" | "PREFIX_ESTIMATE";

export interface RouteSimulationContext {
  destination?: string;
  destinationNumber?: string;
  customerId?: string;
  senderId?: string;
  messageCategory?: string;
  messageId?: string;
  country?: string;
  mcc?: string | null;
  mnc?: string | null;
  operatorName?: string | null;
  metadataSource?: NetworkMetadataSource;
  metadataStatus?: NetworkMetadataStatus;
  isSimulation?: boolean;
}

export interface AuditContext {
  userId?: string;
  ipAddress?: string;
  userAgent?: string;
}

const TRUSTED_OPERATOR_METADATA_SOURCES = new Set<NetworkMetadataSource>([
  "HLR_LOOKUP",
  "MNP_LOOKUP",
  "UPSTREAM_LOOKUP",
  "TRUSTED_INTERNAL",
  "SIMULATOR_MANUAL",
]);

async function recordRoutingAudit(
  action: string,
  details: Record<string, any>,
  auditContext?: AuditContext
) {
  try {
    await prisma.auditLog.create({
      data: {
        userId: auditContext?.userId || null,
        action,
        details: JSON.stringify(details),
        ipAddress: auditContext?.ipAddress || null,
        userAgent: auditContext?.userAgent || null,
      },
    });
  } catch (err: any) {
    logger.error("RoutingAudit", "Failed to persist audit log", { error: err?.message });
  }
}

export const routingEngineService = {
  async list(rawQuery: Record<string, unknown> = {}) {
    const parsed = parseListQuery(rawQuery, {
      defaultLimit: 25,
      defaultSortBy: "priority",
      defaultSortOrder: "asc",
      allowedSortFields: ["priority", "createdAt", "updatedAt", "name", "ruleCode", "status"],
    });

    const where: any = {};
    if (parsed.status && parsed.status !== "ALL") {
      where.status = parsed.status.toUpperCase() === "INACTIVE" ? "DISABLED" : parsed.status.toUpperCase();
    }
    const policyType = typeof rawQuery.policyType === "string" && rawQuery.policyType !== "ALL" ? rawQuery.policyType.trim().toUpperCase() : undefined;
    if (policyType) {
      where.policyType = policyType;
    }
    if (parsed.search) {
      const q = parsed.search;
      where.OR = [
        { name: { contains: q, mode: "insensitive" } },
        { ruleCode: { contains: q, mode: "insensitive" } },
        { targetSupplier: { name: { contains: q, mode: "insensitive" } } },
        { targetRouteGroup: { name: { contains: q, mode: "insensitive" } } },
        {
          conditions: {
            some: {
              OR: [
                { value: { contains: q, mode: "insensitive" } },
                { mcc: { contains: q, mode: "insensitive" } },
                { mnc: { contains: q, mode: "insensitive" } },
                { operatorName: { contains: q, mode: "insensitive" } },
                { country: { contains: q, mode: "insensitive" } },
              ],
            },
          },
        },
      ];
    }

    const [rules, totalRecords] = await Promise.all([
      prisma.routingRule.findMany({
        where,
        skip: parsed.skip,
        take: parsed.take,
        orderBy: buildOrderBy(parsed.sortBy, parsed.sortOrder),
        include: {
          targetSupplier: {
            select: {
              id: true,
              code: true,
              name: true,
              country: true,
              protocol: true,
              status: true,
              connectionStatus: true,
              tpsLimit: true,
            },
          },
          targetRouteGroup: {
            include: {
              members: {
                include: {
                  supplier: {
                    select: { id: true, code: true, name: true, protocol: true, status: true },
                  },
                },
              },
            },
          },
          conditions: {
            orderBy: [{ priority: "asc" }, { createdAt: "asc" }],
          },
        },
      }),
      prisma.routingRule.count({ where }),
    ]);

    return {
      items: rules,
      pagination: buildPaginationMeta(parsed.page, parsed.limit, totalRecords),
      filters: { search: parsed.search || "", status: parsed.status || "all", policyType: policyType || "ALL" },
    };
  },

  async getById(id: string) {
    const rule = await prisma.routingRule.findUnique({
      where: { id },
      include: {
        targetSupplier: true,
        targetRouteGroup: {
          include: {
            members: {
              include: { supplier: true },
            },
          },
        },
        conditions: {
          orderBy: [{ priority: "asc" }, { createdAt: "asc" }],
        },
      },
    });

    if (!rule) {
      throw ApiError.notFound("Routing rule not found");
    }

    return rule;
  },

  async create(
    data: {
      name: string;
      description?: string;
      ruleCode?: string;
      policyType?: string;
      targetSupplierId?: string | null;
      targetRouteGroupId?: string | null;
      priority?: number;
      supplierBaseCost?: number;
      customerSellingRate?: number;
      currency?: string;
      tpsCeiling?: number;
      status?: any;
      effectiveFrom?: Date | string;
      effectiveTo?: Date | string;
      conditions?: RawRoutingConditionInput[];
    },
    auditContext?: AuditContext
  ) {
    if (!data.name || !data.name.trim()) {
      throw ApiError.badRequest("Routing policy name is required");
    }

    let code = data.ruleCode?.trim().toUpperCase();
    if (!code) {
      const count = await prisma.routingRule.count();
      code = `RULE-${(100 + count + 1).toString()}`;
    }

    const existing = await prisma.routingRule.findUnique({ where: { ruleCode: code } });
    if (existing) {
      throw ApiError.badRequest(`Routing rule code '${code}' is already registered`);
    }

    const policyType = (data.policyType || "COUNTRY_BASED").trim().toUpperCase();
    await validateTargetReferences(data.targetSupplierId, data.targetRouteGroupId);
    const normalizedConditions = await validateAndNormalizeConditions(policyType, data.conditions);

    const cost = Number(data.supplierBaseCost) || 0.009;
    const rate = Number(data.customerSellingRate) || 0.014;
    const margin = rate - cost;
    const normalizedStatus = data.status === "INACTIVE" ? "DISABLED" : data.status || "ACTIVE";

    const created = await prisma.routingRule.create({
      data: {
        ruleCode: code,
        name: data.name.trim(),
        description: data.description?.trim() || null,
        policyType: policyType as any,
        targetSupplierId: data.targetSupplierId || null,
        targetRouteGroupId: data.targetRouteGroupId || null,
        priority: data.priority !== undefined ? Number(data.priority) : 1,
        supplierBaseCost: cost,
        customerSellingRate: rate,
        grossMargin: margin,
        currency: data.currency || "USD",
        tpsCeiling: data.tpsCeiling || 250,
        status: normalizedStatus,
        effectiveFrom: data.effectiveFrom ? new Date(data.effectiveFrom) : new Date(),
        effectiveTo: data.effectiveTo ? new Date(data.effectiveTo) : null,
        conditions:
          normalizedConditions.length > 0
            ? {
                create: normalizedConditions,
              }
            : undefined,
      },
      include: {
        targetSupplier: true,
        targetRouteGroup: true,
        conditions: {
          orderBy: [{ priority: "asc" }, { createdAt: "asc" }],
        },
      },
    });

    await recordRoutingAudit(
      "ROUTING_RULE_CREATED",
      {
        ruleId: created.id,
        ruleCode: created.ruleCode,
        name: created.name,
        policyType: created.policyType,
        targetSupplierId: created.targetSupplierId,
        targetRouteGroupId: created.targetRouteGroupId,
        priority: created.priority,
        conditionCount: created.conditions.length,
      },
      auditContext
    );

    return created;
  },

  async update(
    id: string,
    data: {
      name?: string;
      description?: string | null;
      policyType?: string;
      targetSupplierId?: string | null;
      targetRouteGroupId?: string | null;
      priority?: number;
      supplierBaseCost?: number;
      customerSellingRate?: number;
      currency?: string;
      tpsCeiling?: number;
      status?: any;
      effectiveFrom?: Date | string;
      effectiveTo?: Date | string | null;
      conditions?: RawRoutingConditionInput[];
    },
    auditContext?: AuditContext
  ) {
    const existing = await this.getById(id);

    const nextPolicyType = (data.policyType || existing.policyType).trim().toUpperCase();
    const nextSupplierId =
      data.targetSupplierId !== undefined ? data.targetSupplierId : existing.targetSupplierId;
    const nextGroupId =
      data.targetRouteGroupId !== undefined ? data.targetRouteGroupId : existing.targetRouteGroupId;

    await validateTargetReferences(nextSupplierId, nextGroupId);

    let normalizedConditions: Awaited<ReturnType<typeof validateAndNormalizeConditions>> | undefined;
    if (data.conditions !== undefined) {
      normalizedConditions = await validateAndNormalizeConditions(nextPolicyType, data.conditions);
    } else if (data.policyType && data.policyType !== existing.policyType) {
      // Strategy changed without passing new conditions: validate existing conditions against new strategy
      await validateAndNormalizeConditions(
        nextPolicyType,
        existing.conditions.map((c) => ({
          conditionType: c.conditionType,
          operator: c.operator,
          value: c.value,
          logicGate: c.logicGate,
          mobileNetworkId: c.mobileNetworkId,
          mobileCountryId: c.mobileCountryId,
          mcc: c.mccSnapshot || c.mcc,
          mnc: c.mncSnapshot || c.mnc,
          matchMode: c.matchMode,
          operatorName: c.operatorNameSnapshot || c.operatorName,
          country: c.country,
          priority: c.priority,
          isActive: c.isActive,
        }))
      );
    }

    const cost =
      data.supplierBaseCost !== undefined ? Number(data.supplierBaseCost) : Number(existing.supplierBaseCost);
    const rate =
      data.customerSellingRate !== undefined
        ? Number(data.customerSellingRate)
        : Number(existing.customerSellingRate);
    const margin = rate - cost;
    const normalizedStatus = data.status === "INACTIVE" ? "DISABLED" : data.status;

    const updated = await prisma.$transaction(async (tx) => {
      if (normalizedConditions !== undefined) {
        await tx.routingCondition.deleteMany({ where: { routingRuleId: id } });
      }

      return tx.routingRule.update({
        where: { id },
        data: {
          ...(data.name ? { name: data.name.trim() } : {}),
          ...(data.description !== undefined ? { description: data.description?.trim() || null } : {}),
          ...(data.policyType ? { policyType: nextPolicyType as any } : {}),
          ...(data.targetSupplierId !== undefined ? { targetSupplierId: data.targetSupplierId } : {}),
          ...(data.targetRouteGroupId !== undefined ? { targetRouteGroupId: data.targetRouteGroupId } : {}),
          ...(data.priority !== undefined ? { priority: Number(data.priority) } : {}),
          ...(data.supplierBaseCost !== undefined ? { supplierBaseCost: cost } : {}),
          ...(data.customerSellingRate !== undefined ? { customerSellingRate: rate } : {}),
          grossMargin: margin,
          ...(data.currency ? { currency: data.currency } : {}),
          ...(data.tpsCeiling !== undefined ? { tpsCeiling: Number(data.tpsCeiling) } : {}),
          ...(normalizedStatus ? { status: normalizedStatus } : {}),
          ...(data.effectiveFrom ? { effectiveFrom: new Date(data.effectiveFrom) } : {}),
          ...(data.effectiveTo !== undefined
            ? { effectiveTo: data.effectiveTo ? new Date(data.effectiveTo) : null }
            : {}),
          conditions:
            normalizedConditions !== undefined
              ? {
                  create: normalizedConditions,
                }
              : undefined,
        },
        include: {
          targetSupplier: true,
          targetRouteGroup: true,
          conditions: {
            orderBy: [{ priority: "asc" }, { createdAt: "asc" }],
          },
        },
      });
    });

    await recordRoutingAudit(
      "ROUTING_RULE_UPDATED",
      {
        ruleId: updated.id,
        ruleCode: updated.ruleCode,
        policyType: updated.policyType,
        priority: updated.priority,
        conditionCount: updated.conditions.length,
      },
      auditContext
    );

    return updated;
  },

  async deleteCondition(ruleId: string, conditionId: string, auditContext?: AuditContext) {
    const rule = await this.getById(ruleId);
    const target = rule.conditions.find((c) => c.id === conditionId);
    if (!target) {
      throw ApiError.notFound("Routing condition not found on this policy");
    }

    if (rule.policyType === "OPERATOR_BASED" && rule.conditions.length <= 1) {
      throw ApiError.badRequest(
        "Cannot delete the last MCC/MNC condition from an Operator-Based policy. Edit the condition or delete/disable the policy."
      );
    }

    await prisma.routingCondition.delete({ where: { id: conditionId } });

    await recordRoutingAudit(
      "ROUTING_CONDITION_DELETED",
      {
        ruleId,
        ruleCode: rule.ruleCode,
        conditionId,
        conditionType: target.conditionType,
        value: target.value,
      },
      auditContext
    );

    return { id: conditionId, routingRuleId: ruleId, message: "Routing condition deleted" };
  },

  async delete(id: string, auditContext?: AuditContext) {
    const rule = await this.getById(id);
    await prisma.routingRule.delete({ where: { id } });

    await recordRoutingAudit(
      "ROUTING_RULE_DELETED",
      {
        ruleId: id,
        ruleCode: rule.ruleCode,
        name: rule.name,
      },
      auditContext
    );

    return { id, ruleCode: rule.ruleCode, message: "Routing rule deleted" };
  },

  async toggleStatus(
    id: string,
    status: "ACTIVE" | "DISABLED" | "SUSPENDED" | "INACTIVE",
    auditContext?: AuditContext
  ) {
    const existing = await this.getById(id);
    const normalizedStatus = status === "INACTIVE" ? "DISABLED" : status;
    if (!["ACTIVE", "DISABLED", "SUSPENDED"].includes(normalizedStatus)) {
      throw ApiError.badRequest(`Invalid routing rule status '${status}'`);
    }

    const updated = await prisma.routingRule.update({
      where: { id },
      data: { status: normalizedStatus as any },
      include: {
        targetSupplier: true,
        targetRouteGroup: true,
        conditions: {
          orderBy: [{ priority: "asc" }, { createdAt: "asc" }],
        },
      },
    });

    await recordRoutingAudit(
      "ROUTING_RULE_STATUS_CHANGED",
      {
        ruleId: id,
        ruleCode: existing.ruleCode,
        previousStatus: existing.status,
        newStatus: normalizedStatus,
      },
      auditContext
    );

    return updated;
  },

  /**
   * Detailed rule evaluation returning match status, matched condition, precedence rank, and rejection reason
   */
  evaluateRuleMatchDetailed(
    rule: any,
    context: {
      destinationE164: string;
      countryIso2: string;
      countryName?: string;
      operatorMcc: string | null;
      operatorMnc: string | null;
      customerId?: string;
      senderId?: string;
      category?: string;
    }
  ): {
    matched: boolean;
    matchedCondition?: any;
    matchMode?: string | null;
    matchRank: number; // 0 = EXACT_MCC_MNC, 1 = MCC_ONLY, 2 = standard non-operator match
    reason: string;
  } {
    if (rule.status !== "ACTIVE") {
      return { matched: false, matchRank: 99, reason: `Policy status is ${rule.status}` };
    }

    const now = new Date();
    if (rule.effectiveFrom && new Date(rule.effectiveFrom) > now) {
      return { matched: false, matchRank: 99, reason: "Policy effectiveFrom date is in the future" };
    }
    if (rule.effectiveTo && new Date(rule.effectiveTo) < now) {
      return { matched: false, matchRank: 99, reason: "Policy effectiveTo date has expired" };
    }

    // Verify target supplier or route group has an eligible ACTIVE supplier
    if (rule.targetSupplier) {
      if (rule.targetSupplier.status !== "ACTIVE") {
        return {
          matched: false,
          matchRank: 99,
          reason: `Target supplier '${rule.targetSupplier.name}' is ${rule.targetSupplier.status}`,
        };
      }
    } else if (rule.targetRouteGroup) {
      if (rule.targetRouteGroup.status !== "ACTIVE") {
        return {
          matched: false,
          matchRank: 99,
          reason: `Target route group '${rule.targetRouteGroup.name}' is ${rule.targetRouteGroup.status}`,
        };
      }
      const hasActiveMember = (rule.targetRouteGroup.members || []).some(
        (m: any) => m.enabled && m.supplier?.status === "ACTIVE"
      );
      if (!hasActiveMember) {
        return {
          matched: false,
          matchRank: 99,
          reason: `Target route group '${rule.targetRouteGroup.name}' has no active enabled suppliers`,
        };
      }
    } else {
      return { matched: false, matchRank: 99, reason: "Policy has no target supplier or route group assigned" };
    }

    // OPERATOR_BASED (MCC/MNC) evaluation
    if (rule.policyType === "OPERATOR_BASED") {
      if (!context.operatorMcc) {
        return {
          matched: false,
          matchRank: 99,
          reason: "No verified or simulated MCC/MNC network metadata available",
        };
      }

      const activeConditions = (rule.conditions || [])
        .filter((c: any) => c.isActive !== false && c.conditionType?.toUpperCase() === OPERATOR_CONDITION_TYPE)
        .sort((a: any, b: any) => {
          const prioDiff = (a.priority ?? 1) - (b.priority ?? 1);
          if (prioDiff !== 0) return prioDiff;
          // Exact MCC+MNC takes precedence over MCC_ONLY at equal condition priority
          const rankA = a.matchMode === "EXACT_MCC_MNC" ? 0 : 1;
          const rankB = b.matchMode === "EXACT_MCC_MNC" ? 0 : 1;
          return rankA - rankB;
        });

      if (activeConditions.length === 0) {
        return { matched: false, matchRank: 99, reason: "No active MCC/MNC conditions configured" };
      }

      for (const cond of activeConditions) {
        const condMcc = (cond.mccSnapshot || cond.mcc || "").trim();
        const rawCondMnc = cond.mncSnapshot !== undefined ? cond.mncSnapshot : cond.mnc;
        const condMnc = rawCondMnc ? rawCondMnc.trim() : null;
        const condOpName = cond.operatorNameSnapshot || cond.operatorName;
        const mode = cond.matchMode || (condMnc ? "EXACT_MCC_MNC" : "MCC_ONLY");

        if (!condMcc) continue;

        if (mode === "EXACT_MCC_MNC") {
          if (
            context.operatorMcc === condMcc &&
            context.operatorMnc !== null &&
            condMnc !== null &&
            context.operatorMnc === condMnc
          ) {
            return {
              matched: true,
              matchedCondition: cond,
              matchMode: "EXACT_MCC_MNC",
              matchRank: 0,
              reason: `Exact MCC+MNC match (${condMcc}/${condMnc}${condOpName ? ` - ${condOpName}` : ""})`,
            };
          }
        } else if (mode === "MCC_ONLY") {
          if (context.operatorMcc === condMcc) {
            return {
              matched: true,
              matchedCondition: cond,
              matchMode: "MCC_ONLY",
              matchRank: 1,
              reason: `MCC-only match (MCC ${condMcc}${cond.country ? ` - ${cond.country}` : ""})`,
            };
          }
        }
      }

      return {
        matched: false,
        matchRank: 99,
        reason: `Incoming MCC/MNC (${context.operatorMcc}/${context.operatorMnc ?? "null"}) did not match any configured operator rule`,
      };
    }

    // Legacy & non-operator policy types
    if (!rule.conditions || rule.conditions.length === 0) {
      if (rule.policyType === "CATCH_ALL" || rule.policyType === "PRIORITY_BASED") {
        return {
          matched: true,
          matchRank: 2,
          reason: `Matched ${rule.policyType} default policy`,
        };
      }
      return { matched: false, matchRank: 99, reason: "Policy has no conditions configured" };
    }

    let isMatched = true;
    const matchedLabels: string[] = [];

    for (const cond of rule.conditions) {
      if (cond.isActive === false) continue;

      let condPassed = false;
      const type = cond.conditionType.toUpperCase();
      const val = cond.value.trim().toLowerCase();

      if (type === "PREFIX") {
        const cleanVal = cond.value.trim().replace("+", "");
        const cleanDest = context.destinationE164.replace("+", "");
        condPassed = cleanDest.startsWith(cleanVal);
      } else if (type === "COUNTRY") {
        condPassed =
          context.countryIso2.toLowerCase() === val ||
          (context.countryName ? context.countryName.toLowerCase() === val : false) ||
          val === "all" ||
          val === "*";
      } else if (type === "CUSTOMER_ID") {
        condPassed = context.customerId === cond.value.trim();
      } else if (type === "MCC") {
        condPassed = context.operatorMcc !== null && context.operatorMcc === cond.value.trim();
      } else if (type === "MNC") {
        condPassed = context.operatorMnc !== null && context.operatorMnc === cond.value.trim();
      } else if (type === "SENDER_ID") {
        condPassed = context.senderId?.toLowerCase() === val || val === "*";
      } else if (type === "CATEGORY") {
        condPassed = context.category?.toLowerCase() === val || val === "all";
      } else {
        condPassed = true;
      }

      if (cond.operator === "NOT_EQUALS") {
        condPassed = !condPassed;
      }

      if (condPassed) {
        matchedLabels.push(`${type}:${cond.value}`);
      }

      if (cond.logicGate === "OR") {
        isMatched = isMatched || condPassed;
      } else {
        isMatched = isMatched && condPassed;
      }
    }

    return {
      matched: isMatched,
      matchedCondition: isMatched ? rule.conditions[0] : undefined,
      matchMode: null,
      matchRank: 2,
      reason: isMatched
        ? `Matched ${rule.policyType} (${matchedLabels.join(", ") || "rule conditions"})`
        : `Conditions did not match (${rule.conditions.map((c: any) => `${c.conditionType}:${c.value}`).join(", ")})`,
    };
  },

  /**
   * Backward-compatible boolean wrapper
   */
  evaluateRuleMatch(
    rule: any,
    context: {
      destinationE164: string;
      countryIso2: string;
      mcc: string | null;
      mnc: string | null;
      customerId?: string;
      senderId?: string;
      category?: string;
    }
  ): boolean {
    return this.evaluateRuleMatchDetailed(rule, {
      destinationE164: context.destinationE164,
      countryIso2: context.countryIso2,
      operatorMcc: context.mcc,
      operatorMnc: context.mnc,
      customerId: context.customerId,
      senderId: context.senderId,
      category: context.category,
    }).matched;
  },

  /**
   * Complete Route Evaluation & Simulation without sending SMS
   */
  async simulate(context: RouteSimulationContext) {
    const rawDest = context?.destination || context?.destinationNumber || "";
    const resolution = await destinationResolverService.resolve(rawDest);

    // Determine network metadata trust & source
    const explicitMcc = context.mcc ? String(context.mcc).trim() : null;
    const explicitMnc = context.mnc ? String(context.mnc).trim() : null;
    let metadataSource: NetworkMetadataSource = context.metadataSource || "NONE";
    let metadataStatus: NetworkMetadataStatus = context.metadataStatus || "PREFIX_ESTIMATE";

    if (context.isSimulation && explicitMcc) {
      metadataSource = context.metadataSource || "SIMULATOR_MANUAL";
      metadataStatus = "SIMULATED";
    } else if (explicitMcc && TRUSTED_OPERATOR_METADATA_SOURCES.has(metadataSource)) {
      metadataStatus = context.metadataStatus || "VERIFIED";
    } else if (resolution.confidence === "VERIFIED" && resolution.mnc) {
      metadataSource = "TRUSTED_INTERNAL";
      metadataStatus = "VERIFIED";
    } else {
      // Do NOT treat MSISDN prefix estimates as verified operator MCC/MNC
      metadataSource = resolution.prefixMatched ? "PREFIX_ESTIMATE" : "NONE";
      metadataStatus = "PREFIX_ESTIMATE";
    }

    const hasTrustedOperatorMetadata = TRUSTED_OPERATOR_METADATA_SOURCES.has(metadataSource);
    const operatorMcc = hasTrustedOperatorMetadata
      ? explicitMcc || (resolution.confidence === "VERIFIED" ? resolution.mcc : null)
      : null;
    const operatorMnc = hasTrustedOperatorMetadata
      ? explicitMnc !== null
        ? explicitMnc || null
        : resolution.confidence === "VERIFIED"
          ? resolution.mnc
          : null
      : null;

    // Fetch all rules (including inactive for diagnostic visibility in simulator)
    const allRules = await prisma.routingRule.findMany({
      orderBy: [{ priority: "asc" }, { createdAt: "desc" }],
      include: {
        targetSupplier: true,
        targetRouteGroup: {
          include: {
            members: {
              include: { supplier: true },
            },
          },
        },
        conditions: {
          orderBy: [{ priority: "asc" }, { createdAt: "asc" }],
        },
      },
    });

    const evalContext = {
      destinationE164: resolution.e164,
      countryIso2: context.country?.trim() || resolution.countryIso2,
      countryName: resolution.countryName,
      operatorMcc,
      operatorMnc,
      customerId: context.customerId,
      senderId: context.senderId,
      category: context.messageCategory || "OTHER",
    };

    const eligibleMatches: Array<{
      rule: any;
      evalRes: ReturnType<typeof routingEngineService.evaluateRuleMatchDetailed>;
    }> = [];
    const nonMatchingReasons: Array<{
      ruleId: string;
      ruleCode: string;
      name: string;
      policyType: string;
      priority: number;
      reason: string;
    }> = [];

    for (const rule of allRules) {
      const evalRes = this.evaluateRuleMatchDetailed(rule, evalContext);
      if (evalRes.matched) {
        eligibleMatches.push({ rule, evalRes });
      } else {
        nonMatchingReasons.push({
          ruleId: rule.id,
          ruleCode: rule.ruleCode,
          name: rule.name,
          policyType: rule.policyType,
          priority: rule.priority,
          reason: evalRes.reason,
        });
      }
    }

    // Sort eligible matching rules deterministically:
    // 1. Policy priority ascending (1 = highest)
    // 2. Exact MCC+MNC (matchRank 0) before MCC-only (matchRank 1) when priorities are equal
    eligibleMatches.sort((a, b) => {
      const prioDiff = a.rule.priority - b.rule.priority;
      if (prioDiff !== 0) return prioDiff;
      return a.evalRes.matchRank - b.evalRes.matchRank;
    });

    const winning = eligibleMatches[0] || null;
    const selectedRule = winning?.rule || null;
    const matchedCondition = winning?.evalRes.matchedCondition || null;

    const matchingRules = eligibleMatches.map(({ rule, evalRes }) => ({
      id: rule.id,
      ruleCode: rule.ruleCode,
      name: rule.name,
      priority: rule.priority,
      policyType: rule.policyType,
      matchMode: evalRes.matchMode || null,
      reason: evalRes.reason,
    }));

    // Identify eligible suppliers for winning rule
    let selectedSupplier: any = null;
    let selectedRouteGroupInfo: any = null;

    if (selectedRule) {
      if (selectedRule.targetRouteGroup) {
        const groupSim = await routeGroupService.simulate(selectedRule.targetRouteGroup.id, {
          destinationNumber: resolution.e164,
          customerId: context.customerId,
        });
        selectedRouteGroupInfo = groupSim;
        if (groupSim.selectedSupplier) {
          selectedSupplier = groupSim.selectedSupplier;
        }
      } else if (selectedRule.targetSupplier && selectedRule.targetSupplier.status === "ACTIVE") {
        const sup = selectedRule.targetSupplier;
        selectedSupplier = {
          supplierId: sup.id,
          supplierCode: sup.code,
          name: sup.name,
          protocol: sup.protocol,
          cost: Number(selectedRule.supplierBaseCost),
          health: sup.connectionStatus === "CONNECTED" ? "HEALTHY" : "DEGRADED",
        };
      }
    }

    const fallbackUsed = Boolean(selectedRule && selectedRule.policyType !== "OPERATOR_BASED");
    const fallbackReason = !selectedRule
      ? "No eligible routing policy matched"
      : selectedRule.policyType !== "OPERATOR_BASED"
        ? operatorMcc
          ? `No active Operator-Based (MCC-MNC) policy matched ${operatorMcc}/${operatorMnc ?? "*"}; fell back to ${selectedRule.policyType}`
          : `No verified MCC/MNC metadata available (${metadataSource}); used ${selectedRule.policyType} routing`
        : null;

    // Structured routing decision log (debug-only in production, redacts sensitive fields)
    logger.debug("RoutingEngine", "ROUTING_DECISION", {
      messageId: context.messageId || null,
      isSimulation: Boolean(context.isSimulation),
      destinationCountry: evalContext.countryIso2,
      mcc: operatorMcc,
      mnc: operatorMnc,
      metadataSource,
      metadataStatus,
      matchedPolicyId: selectedRule?.id || null,
      matchedPolicyCode: selectedRule?.ruleCode || null,
      matchedConditionId: matchedCondition?.id || null,
      mobileNetworkId: matchedCondition?.mobileNetworkId || null,
      matchMode: winning?.evalRes.matchMode || null,
      selectedSupplierId: selectedSupplier?.supplierId || null,
      routingDecision: selectedSupplier ? "ROUTE_SELECTED" : "NO_ROUTE_FOUND",
      fallbackUsed,
      fallbackReason,
    });

    const sellingRate = selectedRule ? Number(selectedRule.customerSellingRate) : 0.015;
    const supplierCost = selectedSupplier
      ? Number(selectedSupplier.cost)
      : selectedRule
        ? Number(selectedRule.supplierBaseCost)
        : 0.01;
    const grossMargin = sellingRate - supplierCost;
    const marginPct = sellingRate > 0 ? (grossMargin / sellingRate) * 100 : 0;

    return {
      simulationStatus: selectedSupplier ? "SUCCESS" : "NO_ROUTE_FOUND",
      destinationResolution: {
        ...resolution,
        mcc: operatorMcc || resolution.mcc,
        mnc: operatorMnc !== null ? operatorMnc : resolution.mnc,
        operatorName: context.operatorName || matchedCondition?.operatorName || resolution.operatorName,
      },
      metadataSource,
      metadataStatus,
      isSimulatedMetadata: Boolean(context.isSimulation && explicitMcc),
      selectedRule: selectedRule
        ? {
            id: selectedRule.id,
            ruleCode: selectedRule.ruleCode,
            name: selectedRule.name,
            policyType: selectedRule.policyType,
            priority: selectedRule.priority,
            tpsCeiling: selectedRule.tpsCeiling,
          }
        : null,
      matchedCondition: matchedCondition
        ? {
            id: matchedCondition.id,
            conditionType: matchedCondition.conditionType,
            mobileNetworkId: matchedCondition.mobileNetworkId || null,
            mobileCountryId: matchedCondition.mobileCountryId || null,
            mcc: matchedCondition.mccSnapshot || matchedCondition.mcc,
            mnc: matchedCondition.mncSnapshot ?? matchedCondition.mnc,
            matchMode: winning?.evalRes.matchMode || matchedCondition.matchMode,
            priority: matchedCondition.priority,
            operatorName: matchedCondition.operatorNameSnapshot || matchedCondition.operatorName,
            country: matchedCondition.country,
          }
        : null,
      matchReason: winning?.evalRes.reason || "No matching active routing policy found",
      nonMatchingReasons,
      fallbackUsed,
      fallbackReason,
      matchingRulesCount: matchingRules.length,
      matchingRules,
      selectedRouteGroup: selectedRouteGroupInfo,
      selectedSupplier,
      financials: {
        customerSellingRate: sellingRate,
        supplierCost,
        grossMargin,
        marginPercentage: Number(marginPct.toFixed(2)),
        currency: selectedRule?.currency || "USD",
      },
      tpsAvailability: selectedSupplier ? `${selectedRule?.tpsCeiling || 250} TPS Capacity Allocated` : "0 TPS",
    };
  },
};
