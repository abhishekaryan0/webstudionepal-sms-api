import { prisma } from "../../lib/prisma.js";
import { ApiError } from "../../utils/api-error.js";

export interface EffectiveRetryPolicy {
  enrolled: boolean;
  enrollmentStatus: string;
  sourceLayer:
    | "CUSTOMER_OPERATOR"
    | "CUSTOMER_COUNTRY"
    | "CUSTOMER_DEFAULT"
    | "GLOBAL_FALLBACK"
    | "STANDARD_NON_ENROLLED";
  policyId: string | null;
  policyName: string;
  targetDlrPercentage: number;
  minimumDlrPercentage: number;
  warningThreshold: number;
  criticalThreshold: number;
  measurementWindowHours: number;
  minimumSampleSize: number;
  maxAttempts: number;
  maxAlternativeSuppliers: number;
  retryEnabled: boolean;
  retryTemporaryFailures: boolean;
  retryPermanentFailures: boolean;
  sameSupplierRetryEnabled: boolean;
  alternativeSupplierRetryEnabled: boolean;
  retryDelaySeconds: number;
  backoffStrategy: "FIXED" | "LINEAR" | "EXPONENTIAL";
  messageValiditySeconds: number;
  dlrNotificationMode: "FINAL_ONLY" | "INTERMEDIATE_AND_FINAL";
  maxSupplierCostPerMessage: number | null;
}

async function recordAdminAudit(action: string, details: Record<string, any>, adminUserId?: string) {
  await prisma.auditLog
    .create({
      data: {
        userId: adminUserId || null,
        action,
        details: JSON.stringify(details),
      },
    })
    .catch(() => {});
}

export const dlrPolicyService = {
  /**
   * Ensure the global default policy record exists (never auto-enrolls any customer).
   */
  async getOrCreateGlobalPolicy() {
    let policy = await prisma.globalDlrPolicy.findFirst({
      where: { active: true },
      orderBy: { createdAt: "asc" },
    });

    if (!policy) {
      policy = await prisma.globalDlrPolicy.create({
        data: {
          name: "RevoxTelecom Global Default DLR Policy",
          targetDlrPercentage: 75.0,
          minimumDlrPercentage: 70.0,
          warningThreshold: 72.0,
          criticalThreshold: 65.0,
          measurementWindowHours: 24,
          minimumSampleSize: 100,
          maxAttempts: 3,
          maxAlternativeSuppliers: 2,
          retryDelaySeconds: 30,
          backoffStrategy: "EXPONENTIAL",
          messageValiditySeconds: 1800,
          retryTemporaryFailures: true,
          retryPermanentFailures: false,
          sameSupplierRetryEnabled: false,
          alternativeSupplierRetryEnabled: true,
          dlrNotificationMode: "FINAL_ONLY",
          routeQualityWeights: {
            dlr: 50,
            availability: 20,
            latency: 10,
            cost: 10,
            errorRate: 10,
          },
          active: true,
        },
      });
    }

    return policy;
  },

  async updateGlobalPolicy(data: Record<string, any>, adminUserId?: string) {
    const existing = await this.getOrCreateGlobalPolicy();
    const updated = await prisma.globalDlrPolicy.update({
      where: { id: existing.id },
      data: {
        ...(data.name !== undefined ? { name: data.name } : {}),
        ...(data.targetDlrPercentage !== undefined ? { targetDlrPercentage: data.targetDlrPercentage } : {}),
        ...(data.minimumDlrPercentage !== undefined ? { minimumDlrPercentage: data.minimumDlrPercentage } : {}),
        ...(data.warningThreshold !== undefined ? { warningThreshold: data.warningThreshold } : {}),
        ...(data.criticalThreshold !== undefined ? { criticalThreshold: data.criticalThreshold } : {}),
        ...(data.measurementWindowHours !== undefined ? { measurementWindowHours: data.measurementWindowHours } : {}),
        ...(data.minimumSampleSize !== undefined ? { minimumSampleSize: data.minimumSampleSize } : {}),
        ...(data.maxAttempts !== undefined ? { maxAttempts: data.maxAttempts } : {}),
        ...(data.maxAlternativeSuppliers !== undefined ? { maxAlternativeSuppliers: data.maxAlternativeSuppliers } : {}),
        ...(data.retryDelaySeconds !== undefined ? { retryDelaySeconds: data.retryDelaySeconds } : {}),
        ...(data.backoffStrategy !== undefined ? { backoffStrategy: data.backoffStrategy } : {}),
        ...(data.messageValiditySeconds !== undefined ? { messageValiditySeconds: data.messageValiditySeconds } : {}),
        ...(data.retryTemporaryFailures !== undefined ? { retryTemporaryFailures: data.retryTemporaryFailures } : {}),
        ...(data.retryPermanentFailures !== undefined ? { retryPermanentFailures: data.retryPermanentFailures } : {}),
        ...(data.sameSupplierRetryEnabled !== undefined ? { sameSupplierRetryEnabled: data.sameSupplierRetryEnabled } : {}),
        ...(data.alternativeSupplierRetryEnabled !== undefined
          ? { alternativeSupplierRetryEnabled: data.alternativeSupplierRetryEnabled }
          : {}),
        ...(data.dlrNotificationMode !== undefined ? { dlrNotificationMode: data.dlrNotificationMode } : {}),
        ...(data.maxSupplierCostPerMessage !== undefined
          ? { maxSupplierCostPerMessage: data.maxSupplierCostPerMessage }
          : {}),
        ...(data.routeQualityWeights !== undefined ? { routeQualityWeights: data.routeQualityWeights } : {}),
      },
    });
    await recordAdminAudit("UPDATE_GLOBAL_DLR_POLICY", { policyId: updated.id, changes: data }, adminUserId);
    return updated;
  },

  /**
   * Resolve effective policy strictly honoring Admin enrollment & configuration precedence:
   * 1. Customer + Country + Operator
   * 2. Customer + Country
   * 3. Customer default policy
   * 4. Global fallback (ONLY if customer is explicitly enrolled AND allowGlobalFallback=true)
   * 5. Disabled -> standard non-enrolled routing (returns enrolled=false, policy=null)
   */
  async resolveEffectivePolicy(
    customerId: string,
    mobileCountryId?: string | null,
    mobileNetworkId?: string | null
  ): Promise<EffectiveRetryPolicy> {
    const enrollment = await prisma.customerRetryEnrollment.findUnique({
      where: { customerId },
    });

    if (!enrollment || !enrollment.enabled || enrollment.status !== "ENABLED") {
      return {
        enrolled: false,
        enrollmentStatus: enrollment?.status || "DISABLED",
        sourceLayer: "STANDARD_NON_ENROLLED",
        policyId: null,
        policyName: "Standard Routing (Not Enrolled)",
        targetDlrPercentage: 0,
        minimumDlrPercentage: 0,
        warningThreshold: 0,
        criticalThreshold: 0,
        measurementWindowHours: 24,
        minimumSampleSize: 100,
        maxAttempts: 1,
        maxAlternativeSuppliers: 0,
        retryEnabled: false,
        retryTemporaryFailures: false,
        retryPermanentFailures: false,
        sameSupplierRetryEnabled: false,
        alternativeSupplierRetryEnabled: false,
        retryDelaySeconds: 0,
        backoffStrategy: "EXPONENTIAL",
        messageValiditySeconds: 1800,
        dlrNotificationMode: "FINAL_ONLY",
        maxSupplierCostPerMessage: null,
      };
    }

    const customerDefault = await prisma.customerDlrPolicy.findUnique({
      where: { customerId },
    });

    // Layer 1: Customer + Country + Operator
    if (mobileNetworkId) {
      const opPolicy = await prisma.customerOperatorDlrPolicy.findUnique({
        where: {
          customerId_mobileNetworkId: { customerId, mobileNetworkId },
        },
        include: { mobileNetwork: true, country: true },
      });
      if (opPolicy && opPolicy.active) {
        return {
          enrolled: true,
          enrollmentStatus: enrollment.status,
          sourceLayer: "CUSTOMER_OPERATOR",
          policyId: opPolicy.id,
          policyName: `${opPolicy.country.countryName} / ${opPolicy.mobileNetwork.operatorName} Override`,
          targetDlrPercentage: Number(opPolicy.targetDlrPercentage),
          minimumDlrPercentage: Number(opPolicy.minimumDlrPercentage),
          warningThreshold: Number(customerDefault?.warningThreshold ?? 72),
          criticalThreshold: Number(customerDefault?.criticalThreshold ?? 65),
          measurementWindowHours: customerDefault?.measurementWindowHours ?? 24,
          minimumSampleSize: customerDefault?.minimumSampleSize ?? 100,
          maxAttempts: opPolicy.maxAttempts,
          maxAlternativeSuppliers: opPolicy.maxAlternativeSuppliers,
          retryEnabled: opPolicy.retryEnabled,
          retryTemporaryFailures: opPolicy.retryTemporaryFailures,
          retryPermanentFailures: opPolicy.retryPermanentFailures,
          sameSupplierRetryEnabled: opPolicy.sameSupplierRetryEnabled,
          alternativeSupplierRetryEnabled: opPolicy.alternativeSupplierRetryEnabled,
          retryDelaySeconds: opPolicy.retryDelaySeconds,
          backoffStrategy: (opPolicy.backoffStrategy as any) || "EXPONENTIAL",
          messageValiditySeconds: opPolicy.messageValiditySeconds,
          dlrNotificationMode: (customerDefault?.dlrNotificationMode as any) || "FINAL_ONLY",
          maxSupplierCostPerMessage:
            opPolicy.maxSupplierCostPerMessage !== null
              ? Number(opPolicy.maxSupplierCostPerMessage)
              : customerDefault?.maxSupplierCostPerMessage !== null && customerDefault?.maxSupplierCostPerMessage !== undefined
              ? Number(customerDefault.maxSupplierCostPerMessage)
              : null,
        };
      }
    }

    // Layer 2: Customer + Country
    if (mobileCountryId) {
      const countryPolicy = await prisma.customerCountryDlrPolicy.findUnique({
        where: {
          customerId_mobileCountryId: { customerId, mobileCountryId },
        },
        include: { country: true },
      });
      if (countryPolicy && countryPolicy.active) {
        return {
          enrolled: true,
          enrollmentStatus: enrollment.status,
          sourceLayer: "CUSTOMER_COUNTRY",
          policyId: countryPolicy.id,
          policyName: `${countryPolicy.country.countryName} Country Policy`,
          targetDlrPercentage: Number(countryPolicy.targetDlrPercentage),
          minimumDlrPercentage: Number(countryPolicy.minimumDlrPercentage),
          warningThreshold: Number(countryPolicy.warningThreshold),
          criticalThreshold: Number(countryPolicy.criticalThreshold),
          measurementWindowHours: countryPolicy.measurementWindowHours,
          minimumSampleSize: countryPolicy.minimumSampleSize,
          maxAttempts: countryPolicy.maxAttempts,
          maxAlternativeSuppliers: countryPolicy.maxAlternativeSuppliers,
          retryEnabled: countryPolicy.retryEnabled,
          retryTemporaryFailures: countryPolicy.retryTemporaryFailures,
          retryPermanentFailures: countryPolicy.retryPermanentFailures,
          sameSupplierRetryEnabled: countryPolicy.sameSupplierRetryEnabled,
          alternativeSupplierRetryEnabled: countryPolicy.alternativeSupplierRetryEnabled,
          retryDelaySeconds: countryPolicy.retryDelaySeconds,
          backoffStrategy: (countryPolicy.backoffStrategy as any) || "EXPONENTIAL",
          messageValiditySeconds: countryPolicy.messageValiditySeconds,
          dlrNotificationMode: (customerDefault?.dlrNotificationMode as any) || "FINAL_ONLY",
          maxSupplierCostPerMessage:
            countryPolicy.maxSupplierCostPerMessage !== null
              ? Number(countryPolicy.maxSupplierCostPerMessage)
              : customerDefault?.maxSupplierCostPerMessage !== null && customerDefault?.maxSupplierCostPerMessage !== undefined
              ? Number(customerDefault.maxSupplierCostPerMessage)
              : null,
        };
      }
    }

    // Layer 3: Customer-specific default policy
    if (customerDefault && customerDefault.active) {
      return {
        enrolled: true,
        enrollmentStatus: enrollment.status,
        sourceLayer: "CUSTOMER_DEFAULT",
        policyId: customerDefault.id,
        policyName: customerDefault.policyName,
        targetDlrPercentage: Number(customerDefault.targetDlrPercentage),
        minimumDlrPercentage: Number(customerDefault.minimumDlrPercentage),
        warningThreshold: Number(customerDefault.warningThreshold),
        criticalThreshold: Number(customerDefault.criticalThreshold),
        measurementWindowHours: customerDefault.measurementWindowHours,
        minimumSampleSize: customerDefault.minimumSampleSize,
        maxAttempts: customerDefault.maxAttempts,
        maxAlternativeSuppliers: customerDefault.maxAlternativeSuppliers,
        retryEnabled: true,
        retryTemporaryFailures: customerDefault.retryTemporaryFailures,
        retryPermanentFailures: customerDefault.retryPermanentFailures,
        sameSupplierRetryEnabled: customerDefault.sameSupplierRetryEnabled,
        alternativeSupplierRetryEnabled: customerDefault.alternativeSupplierRetryEnabled,
        retryDelaySeconds: customerDefault.retryDelaySeconds,
        backoffStrategy: (customerDefault.backoffStrategy as any) || "EXPONENTIAL",
        messageValiditySeconds: customerDefault.messageValiditySeconds,
        dlrNotificationMode: (customerDefault.dlrNotificationMode as any) || "FINAL_ONLY",
        maxSupplierCostPerMessage:
          customerDefault.maxSupplierCostPerMessage !== null
            ? Number(customerDefault.maxSupplierCostPerMessage)
            : null,
      };
    }

    // Layer 4: Global policy (ONLY if enrolled & allowGlobalFallback = true)
    if (enrollment.allowGlobalFallback) {
      const globalPol = await this.getOrCreateGlobalPolicy();
      return {
        enrolled: true,
        enrollmentStatus: enrollment.status,
        sourceLayer: "GLOBAL_FALLBACK",
        policyId: globalPol.id,
        policyName: globalPol.name,
        targetDlrPercentage: Number(globalPol.targetDlrPercentage),
        minimumDlrPercentage: Number(globalPol.minimumDlrPercentage),
        warningThreshold: Number(globalPol.warningThreshold),
        criticalThreshold: Number(globalPol.criticalThreshold),
        measurementWindowHours: globalPol.measurementWindowHours,
        minimumSampleSize: globalPol.minimumSampleSize,
        maxAttempts: globalPol.maxAttempts,
        maxAlternativeSuppliers: globalPol.maxAlternativeSuppliers,
        retryEnabled: true,
        retryTemporaryFailures: globalPol.retryTemporaryFailures,
        retryPermanentFailures: globalPol.retryPermanentFailures,
        sameSupplierRetryEnabled: globalPol.sameSupplierRetryEnabled,
        alternativeSupplierRetryEnabled: globalPol.alternativeSupplierRetryEnabled,
        retryDelaySeconds: globalPol.retryDelaySeconds,
        backoffStrategy: (globalPol.backoffStrategy as any) || "EXPONENTIAL",
        messageValiditySeconds: globalPol.messageValiditySeconds,
        dlrNotificationMode: (globalPol.dlrNotificationMode as any) || "FINAL_ONLY",
        maxSupplierCostPerMessage:
          globalPol.maxSupplierCostPerMessage !== null
            ? Number(globalPol.maxSupplierCostPerMessage)
            : null,
      };
    }

    // Enrolled without a configured policy and global fallback disallowed -> safe standard fallback
    return {
      enrolled: true,
      enrollmentStatus: "PENDING_CONFIGURATION",
      sourceLayer: "STANDARD_NON_ENROLLED",
      policyId: null,
      policyName: "Pending Customer Policy",
      targetDlrPercentage: 75,
      minimumDlrPercentage: 70,
      warningThreshold: 72,
      criticalThreshold: 65,
      measurementWindowHours: 24,
      minimumSampleSize: 100,
      maxAttempts: 1,
      maxAlternativeSuppliers: 0,
      retryEnabled: false,
      retryTemporaryFailures: false,
      retryPermanentFailures: false,
      sameSupplierRetryEnabled: false,
      alternativeSupplierRetryEnabled: false,
      retryDelaySeconds: 30,
      backoffStrategy: "EXPONENTIAL",
      messageValiditySeconds: 1800,
      dlrNotificationMode: "FINAL_ONLY",
      maxSupplierCostPerMessage: null,
    };
  },

  /**
   * List all customers with their enrollment state, assigned policy, retry volume, recovery rate, and extra supplier cost.
   */
  async listCustomerRetryManagement(filters?: { search?: string; status?: string }) {
    const where: any = {};
    if (filters?.search?.trim()) {
      const q = filters.search.trim();
      where.OR = [
        { displayName: { contains: q, mode: "insensitive" } },
        { companyName: { contains: q, mode: "insensitive" } },
        { customerCode: { contains: q, mode: "insensitive" } },
      ];
    }

    const customers = await prisma.customer.findMany({
      where,
      orderBy: { createdAt: "desc" },
      include: {
        retryEnrollment: true,
        dlrPolicy: true,
        countryDlrPolicies: {
          include: {
            country: { select: { id: true, countryName: true, iso2: true } },
          },
        },
        _count: {
          select: { messages: true },
        },
      },
    });

    const customerIds = customers.map((c) => c.id);
    const retryStats = await prisma.customerMessage.groupBy({
      by: ["customerId"],
      where: {
        customerId: { in: customerIds },
        currentAttempt: { gt: 1 },
      },
      _count: { id: true },
      _sum: { retrySupplierCost: true },
    });

    const recoveredStats = await prisma.customerMessage.groupBy({
      by: ["customerId"],
      where: {
        customerId: { in: customerIds },
        currentAttempt: { gt: 1 },
        status: "DELIVERED",
      },
      _count: { id: true },
    });

    const lastActivityRows = await prisma.customerMessage.groupBy({
      by: ["customerId"],
      where: { customerId: { in: customerIds } },
      _max: { createdAt: true },
    });

    const retryMap = new Map(retryStats.map((r) => [r.customerId, r]));
    const recoveredMap = new Map(recoveredStats.map((r) => [r.customerId, r._count.id]));
    const activityMap = new Map(lastActivityRows.map((r) => [r.customerId, r._max.createdAt]));

    let rows = customers.map((c) => {
      const enr = c.retryEnrollment;
      const pol = c.dlrPolicy;
      const retryRow = retryMap.get(c.id);
      const retryVolume = retryRow?._count.id || 0;
      const recoveredCount = recoveredMap.get(c.id) || 0;
      const recoveryRate = retryVolume > 0 ? Number(((recoveredCount / retryVolume) * 100).toFixed(2)) : 0;
      const additionalSupplierCost = Number(retryRow?._sum.retrySupplierCost || 0);
      const enrollmentStatus = enr?.status || "DISABLED";
      const enabled = Boolean(enr?.enabled && enrollmentStatus === "ENABLED");

      return {
        customerId: c.id,
        customerCode: c.customerCode,
        customerName: c.companyName || c.displayName,
        displayName: c.displayName,
        accountStatus: c.accountStatus,
        connectionType: c.connectionType,
        intelligentRetryEnabled: enabled,
        enrollmentStatus,
        allowGlobalFallback: enr?.allowGlobalFallback ?? false,
        assignedPolicyName: pol?.policyName || (enr?.allowGlobalFallback ? "Global Default Fallback" : "Not Configured"),
        defaultTargetDlr: pol ? Number(pol.targetDlrPercentage) : 75,
        maxAttempts: pol?.maxAttempts ?? 3,
        assignedCountriesCount: c.countryDlrPolicies.length,
        assignedCountries: c.countryDlrPolicies.map((cp) => ({
          id: cp.id,
          mobileCountryId: cp.mobileCountryId,
          countryName: cp.country.countryName,
          iso2: cp.country.iso2,
          targetDlrPercentage: Number(cp.targetDlrPercentage),
          maxAttempts: cp.maxAttempts,
          retryEnabled: cp.retryEnabled,
        })),
        totalMessages: c._count.messages,
        retryVolume,
        recoveredCount,
        recoveryRate,
        additionalSupplierCost,
        lastActivity: activityMap.get(c.id)?.toISOString() || c.updatedAt.toISOString(),
        enabledAt: enr?.enabledAt?.toISOString() || null,
        disabledAt: enr?.disabledAt?.toISOString() || null,
      };
    });

    if (filters?.status && filters.status !== "ALL") {
      if (filters.status === "ENABLED") {
        rows = rows.filter((r) => r.intelligentRetryEnabled);
      } else if (filters.status === "DISABLED") {
        rows = rows.filter((r) => !r.intelligentRetryEnabled);
      } else {
        rows = rows.filter((r) => r.enrollmentStatus === filters.status);
      }
    }

    return {
      items: rows,
      summary: {
        totalCustomers: rows.length,
        enrolledCount: rows.filter((r) => r.intelligentRetryEnabled).length,
        disabledCount: rows.filter((r) => !r.intelligentRetryEnabled).length,
        totalRetryVolume: rows.reduce((acc, r) => acc + r.retryVolume, 0),
        totalAdditionalCost: Number(rows.reduce((acc, r) => acc + r.additionalSupplierCost, 0).toFixed(4)),
      },
    };
  },

  async getCustomerRetryDetail(customerId: string) {
    const customer = await prisma.customer.findUnique({
      where: { id: customerId },
      include: {
        retryEnrollment: true,
        dlrPolicy: true,
        countryDlrPolicies: {
          include: {
            country: true,
          },
          orderBy: { country: { countryName: "asc" } },
        },
        operatorDlrPolicies: {
          include: {
            country: true,
            mobileNetwork: true,
          },
          orderBy: { createdAt: "desc" },
        },
      },
    });

    if (!customer) {
      throw ApiError.notFound("Customer not found");
    }

    return {
      customer: {
        id: customer.id,
        customerCode: customer.customerCode,
        displayName: customer.displayName,
        companyName: customer.companyName,
        accountStatus: customer.accountStatus,
        connectionType: customer.connectionType,
      },
      enrollment: customer.retryEnrollment || {
        customerId: customer.id,
        status: "DISABLED",
        enabled: false,
        allowGlobalFallback: false,
      },
      policy: customer.dlrPolicy,
      countryPolicies: customer.countryDlrPolicies.map((cp) => ({
        ...cp,
        targetDlrPercentage: Number(cp.targetDlrPercentage),
        minimumDlrPercentage: Number(cp.minimumDlrPercentage),
        warningThreshold: Number(cp.warningThreshold),
        criticalThreshold: Number(cp.criticalThreshold),
        maxSupplierCostPerMessage: cp.maxSupplierCostPerMessage ? Number(cp.maxSupplierCostPerMessage) : null,
      })),
      operatorPolicies: customer.operatorDlrPolicies.map((op) => ({
        ...op,
        targetDlrPercentage: Number(op.targetDlrPercentage),
        minimumDlrPercentage: Number(op.minimumDlrPercentage),
        maxSupplierCostPerMessage: op.maxSupplierCostPerMessage ? Number(op.maxSupplierCostPerMessage) : null,
      })),
    };
  },

  /**
   * Enable or disable intelligent retry for a single customer.
   * Disabling stops future automatic retries without cancelling/deleting in-flight attempt history.
   */
  async updateEnrollment(
    customerId: string,
    payload: {
      enabled: boolean;
      status?: "DISABLED" | "ENABLED" | "SUSPENDED" | "PENDING_CONFIGURATION";
      allowGlobalFallback?: boolean;
    },
    adminUserId?: string
  ) {
    const customer = await prisma.customer.findUnique({ where: { id: customerId } });
    if (!customer) throw ApiError.notFound("Customer not found");

    const now = new Date();
    const targetStatus = payload.status || (payload.enabled ? "ENABLED" : "DISABLED");
    const isEnabled = payload.enabled && targetStatus === "ENABLED";

    const enrollment = await prisma.customerRetryEnrollment.upsert({
      where: { customerId },
      create: {
        customerId,
        enabled: isEnabled,
        status: targetStatus,
        allowGlobalFallback: payload.allowGlobalFallback ?? false,
        enabledAt: isEnabled ? now : null,
        disabledAt: isEnabled ? null : now,
        updatedBy: adminUserId || null,
      },
      update: {
        enabled: isEnabled,
        status: targetStatus,
        ...(payload.allowGlobalFallback !== undefined
          ? { allowGlobalFallback: payload.allowGlobalFallback }
          : {}),
        ...(isEnabled ? { enabledAt: now } : { disabledAt: now }),
        updatedBy: adminUserId || null,
      },
    });

    // Ensure a customer default policy row exists when first enabled (if none yet)
    if (isEnabled) {
      await prisma.customerDlrPolicy.upsert({
        where: { customerId },
        create: {
          customerId,
          policyName: `${customer.displayName} Default DLR Policy`,
        },
        update: {},
      });
    } else {
      // Safe transition: cancel future pending retry jobs while preserving attempt & DLR history
      await prisma.dlrRetryJob.updateMany({
        where: {
          customerId,
          status: "PENDING",
        },
        data: {
          status: "CANCELLED",
          reason: "Customer intelligent retry disabled by Superadmin",
        },
      });
    }

    await recordAdminAudit(
      isEnabled ? "ENABLE_CUSTOMER_INTELLIGENT_RETRY" : "DISABLE_CUSTOMER_INTELLIGENT_RETRY",
      { customerId, customerCode: customer.customerCode, status: targetStatus },
      adminUserId
    );

    return enrollment;
  },

  async bulkUpdateEnrollment(customerIds: string[], enabled: boolean, adminUserId?: string) {
    if (!Array.isArray(customerIds) || customerIds.length === 0) {
      throw ApiError.badRequest("At least one customer ID is required");
    }

    const results = [];
    for (const id of customerIds) {
      const updated = await this.updateEnrollment(id, { enabled }, adminUserId);
      results.push(updated);
    }

    await recordAdminAudit(
      enabled ? "BULK_ENABLE_INTELLIGENT_RETRY" : "BULK_DISABLE_INTELLIGENT_RETRY",
      { customerIds, count: results.length },
      adminUserId
    );

    return { count: results.length, enabled, customerIds };
  },

  async upsertCustomerPolicy(customerId: string, data: Record<string, any>, adminUserId?: string) {
    const customer = await prisma.customer.findUnique({ where: { id: customerId } });
    if (!customer) throw ApiError.notFound("Customer not found");

    const policy = await prisma.customerDlrPolicy.upsert({
      where: { customerId },
      create: {
        customerId,
        policyName: data.policyName || `${customer.displayName} Default DLR Policy`,
        ...(data.targetDlrPercentage !== undefined ? { targetDlrPercentage: data.targetDlrPercentage } : {}),
        ...(data.minimumDlrPercentage !== undefined ? { minimumDlrPercentage: data.minimumDlrPercentage } : {}),
        ...(data.warningThreshold !== undefined ? { warningThreshold: data.warningThreshold } : {}),
        ...(data.criticalThreshold !== undefined ? { criticalThreshold: data.criticalThreshold } : {}),
        ...(data.measurementWindowHours !== undefined ? { measurementWindowHours: data.measurementWindowHours } : {}),
        ...(data.minimumSampleSize !== undefined ? { minimumSampleSize: data.minimumSampleSize } : {}),
        ...(data.maxAttempts !== undefined ? { maxAttempts: data.maxAttempts } : {}),
        ...(data.maxAlternativeSuppliers !== undefined ? { maxAlternativeSuppliers: data.maxAlternativeSuppliers } : {}),
        ...(data.retryDelaySeconds !== undefined ? { retryDelaySeconds: data.retryDelaySeconds } : {}),
        ...(data.backoffStrategy !== undefined ? { backoffStrategy: data.backoffStrategy } : {}),
        ...(data.messageValiditySeconds !== undefined ? { messageValiditySeconds: data.messageValiditySeconds } : {}),
        ...(data.retryTemporaryFailures !== undefined ? { retryTemporaryFailures: data.retryTemporaryFailures } : {}),
        ...(data.retryPermanentFailures !== undefined ? { retryPermanentFailures: data.retryPermanentFailures } : {}),
        ...(data.sameSupplierRetryEnabled !== undefined ? { sameSupplierRetryEnabled: data.sameSupplierRetryEnabled } : {}),
        ...(data.alternativeSupplierRetryEnabled !== undefined
          ? { alternativeSupplierRetryEnabled: data.alternativeSupplierRetryEnabled }
          : {}),
        ...(data.dlrNotificationMode !== undefined ? { dlrNotificationMode: data.dlrNotificationMode } : {}),
        ...(data.maxSupplierCostPerMessage !== undefined
          ? { maxSupplierCostPerMessage: data.maxSupplierCostPerMessage }
          : {}),
        active: data.active ?? true,
      },
      update: {
        ...(data.policyName !== undefined ? { policyName: data.policyName } : {}),
        ...(data.targetDlrPercentage !== undefined ? { targetDlrPercentage: data.targetDlrPercentage } : {}),
        ...(data.minimumDlrPercentage !== undefined ? { minimumDlrPercentage: data.minimumDlrPercentage } : {}),
        ...(data.warningThreshold !== undefined ? { warningThreshold: data.warningThreshold } : {}),
        ...(data.criticalThreshold !== undefined ? { criticalThreshold: data.criticalThreshold } : {}),
        ...(data.measurementWindowHours !== undefined ? { measurementWindowHours: data.measurementWindowHours } : {}),
        ...(data.minimumSampleSize !== undefined ? { minimumSampleSize: data.minimumSampleSize } : {}),
        ...(data.maxAttempts !== undefined ? { maxAttempts: data.maxAttempts } : {}),
        ...(data.maxAlternativeSuppliers !== undefined ? { maxAlternativeSuppliers: data.maxAlternativeSuppliers } : {}),
        ...(data.retryDelaySeconds !== undefined ? { retryDelaySeconds: data.retryDelaySeconds } : {}),
        ...(data.backoffStrategy !== undefined ? { backoffStrategy: data.backoffStrategy } : {}),
        ...(data.messageValiditySeconds !== undefined ? { messageValiditySeconds: data.messageValiditySeconds } : {}),
        ...(data.retryTemporaryFailures !== undefined ? { retryTemporaryFailures: data.retryTemporaryFailures } : {}),
        ...(data.retryPermanentFailures !== undefined ? { retryPermanentFailures: data.retryPermanentFailures } : {}),
        ...(data.sameSupplierRetryEnabled !== undefined ? { sameSupplierRetryEnabled: data.sameSupplierRetryEnabled } : {}),
        ...(data.alternativeSupplierRetryEnabled !== undefined
          ? { alternativeSupplierRetryEnabled: data.alternativeSupplierRetryEnabled }
          : {}),
        ...(data.dlrNotificationMode !== undefined ? { dlrNotificationMode: data.dlrNotificationMode } : {}),
        ...(data.maxSupplierCostPerMessage !== undefined
          ? { maxSupplierCostPerMessage: data.maxSupplierCostPerMessage }
          : {}),
        ...(data.active !== undefined ? { active: data.active } : {}),
      },
    });

    await recordAdminAudit("UPSERT_CUSTOMER_DLR_POLICY", { customerId, policyId: policy.id }, adminUserId);
    return policy;
  },

  async resetCustomerPolicyToDefault(customerId: string, adminUserId?: string) {
    const customer = await prisma.customer.findUnique({ where: { id: customerId } });
    if (!customer) throw ApiError.notFound("Customer not found");
    const globalPol = await this.getOrCreateGlobalPolicy();

    const policy = await prisma.customerDlrPolicy.upsert({
      where: { customerId },
      create: {
        customerId,
        policyName: `${customer.displayName} Default DLR Policy`,
        targetDlrPercentage: globalPol.targetDlrPercentage,
        minimumDlrPercentage: globalPol.minimumDlrPercentage,
        warningThreshold: globalPol.warningThreshold,
        criticalThreshold: globalPol.criticalThreshold,
        measurementWindowHours: globalPol.measurementWindowHours,
        minimumSampleSize: globalPol.minimumSampleSize,
        maxAttempts: globalPol.maxAttempts,
        maxAlternativeSuppliers: globalPol.maxAlternativeSuppliers,
        retryDelaySeconds: globalPol.retryDelaySeconds,
        backoffStrategy: globalPol.backoffStrategy,
        messageValiditySeconds: globalPol.messageValiditySeconds,
        retryTemporaryFailures: globalPol.retryTemporaryFailures,
        retryPermanentFailures: globalPol.retryPermanentFailures,
        sameSupplierRetryEnabled: globalPol.sameSupplierRetryEnabled,
        alternativeSupplierRetryEnabled: globalPol.alternativeSupplierRetryEnabled,
        dlrNotificationMode: globalPol.dlrNotificationMode,
        maxSupplierCostPerMessage: globalPol.maxSupplierCostPerMessage,
        active: true,
      },
      update: {
        policyName: `${customer.displayName} Default DLR Policy`,
        targetDlrPercentage: globalPol.targetDlrPercentage,
        minimumDlrPercentage: globalPol.minimumDlrPercentage,
        warningThreshold: globalPol.warningThreshold,
        criticalThreshold: globalPol.criticalThreshold,
        measurementWindowHours: globalPol.measurementWindowHours,
        minimumSampleSize: globalPol.minimumSampleSize,
        maxAttempts: globalPol.maxAttempts,
        maxAlternativeSuppliers: globalPol.maxAlternativeSuppliers,
        retryDelaySeconds: globalPol.retryDelaySeconds,
        backoffStrategy: globalPol.backoffStrategy,
        messageValiditySeconds: globalPol.messageValiditySeconds,
        retryTemporaryFailures: globalPol.retryTemporaryFailures,
        retryPermanentFailures: globalPol.retryPermanentFailures,
        sameSupplierRetryEnabled: globalPol.sameSupplierRetryEnabled,
        alternativeSupplierRetryEnabled: globalPol.alternativeSupplierRetryEnabled,
        dlrNotificationMode: globalPol.dlrNotificationMode,
        maxSupplierCostPerMessage: globalPol.maxSupplierCostPerMessage,
        active: true,
      },
    });

    await recordAdminAudit("RESET_CUSTOMER_DLR_POLICY", { customerId }, adminUserId);
    return policy;
  },

  async upsertCustomerCountryPolicy(
    customerId: string,
    mobileCountryId: string,
    data: Record<string, any>,
    adminUserId?: string
  ) {
    const [customer, country] = await Promise.all([
      prisma.customer.findUnique({ where: { id: customerId } }),
      prisma.mobileCountry.findUnique({ where: { id: mobileCountryId } }),
    ]);
    if (!customer) throw ApiError.notFound("Customer not found");
    if (!country) throw ApiError.notFound("Country not found");

    const policy = await prisma.customerCountryDlrPolicy.upsert({
      where: {
        customerId_mobileCountryId: { customerId, mobileCountryId },
      },
      create: {
        customerId,
        mobileCountryId,
        ...(data.targetDlrPercentage !== undefined ? { targetDlrPercentage: data.targetDlrPercentage } : {}),
        ...(data.minimumDlrPercentage !== undefined ? { minimumDlrPercentage: data.minimumDlrPercentage } : {}),
        ...(data.warningThreshold !== undefined ? { warningThreshold: data.warningThreshold } : {}),
        ...(data.criticalThreshold !== undefined ? { criticalThreshold: data.criticalThreshold } : {}),
        ...(data.measurementWindowHours !== undefined ? { measurementWindowHours: data.measurementWindowHours } : {}),
        ...(data.minimumSampleSize !== undefined ? { minimumSampleSize: data.minimumSampleSize } : {}),
        ...(data.maxAttempts !== undefined ? { maxAttempts: data.maxAttempts } : {}),
        ...(data.maxAlternativeSuppliers !== undefined ? { maxAlternativeSuppliers: data.maxAlternativeSuppliers } : {}),
        ...(data.retryEnabled !== undefined ? { retryEnabled: data.retryEnabled } : {}),
        ...(data.retryTemporaryFailures !== undefined ? { retryTemporaryFailures: data.retryTemporaryFailures } : {}),
        ...(data.retryPermanentFailures !== undefined ? { retryPermanentFailures: data.retryPermanentFailures } : {}),
        ...(data.sameSupplierRetryEnabled !== undefined ? { sameSupplierRetryEnabled: data.sameSupplierRetryEnabled } : {}),
        ...(data.alternativeSupplierRetryEnabled !== undefined
          ? { alternativeSupplierRetryEnabled: data.alternativeSupplierRetryEnabled }
          : {}),
        ...(data.retryDelaySeconds !== undefined ? { retryDelaySeconds: data.retryDelaySeconds } : {}),
        ...(data.backoffStrategy !== undefined ? { backoffStrategy: data.backoffStrategy } : {}),
        ...(data.messageValiditySeconds !== undefined ? { messageValiditySeconds: data.messageValiditySeconds } : {}),
        ...(data.maxSupplierCostPerMessage !== undefined
          ? { maxSupplierCostPerMessage: data.maxSupplierCostPerMessage }
          : {}),
        active: data.active ?? true,
      },
      update: {
        ...(data.targetDlrPercentage !== undefined ? { targetDlrPercentage: data.targetDlrPercentage } : {}),
        ...(data.minimumDlrPercentage !== undefined ? { minimumDlrPercentage: data.minimumDlrPercentage } : {}),
        ...(data.warningThreshold !== undefined ? { warningThreshold: data.warningThreshold } : {}),
        ...(data.criticalThreshold !== undefined ? { criticalThreshold: data.criticalThreshold } : {}),
        ...(data.measurementWindowHours !== undefined ? { measurementWindowHours: data.measurementWindowHours } : {}),
        ...(data.minimumSampleSize !== undefined ? { minimumSampleSize: data.minimumSampleSize } : {}),
        ...(data.maxAttempts !== undefined ? { maxAttempts: data.maxAttempts } : {}),
        ...(data.maxAlternativeSuppliers !== undefined ? { maxAlternativeSuppliers: data.maxAlternativeSuppliers } : {}),
        ...(data.retryEnabled !== undefined ? { retryEnabled: data.retryEnabled } : {}),
        ...(data.retryTemporaryFailures !== undefined ? { retryTemporaryFailures: data.retryTemporaryFailures } : {}),
        ...(data.retryPermanentFailures !== undefined ? { retryPermanentFailures: data.retryPermanentFailures } : {}),
        ...(data.sameSupplierRetryEnabled !== undefined ? { sameSupplierRetryEnabled: data.sameSupplierRetryEnabled } : {}),
        ...(data.alternativeSupplierRetryEnabled !== undefined
          ? { alternativeSupplierRetryEnabled: data.alternativeSupplierRetryEnabled }
          : {}),
        ...(data.retryDelaySeconds !== undefined ? { retryDelaySeconds: data.retryDelaySeconds } : {}),
        ...(data.backoffStrategy !== undefined ? { backoffStrategy: data.backoffStrategy } : {}),
        ...(data.messageValiditySeconds !== undefined ? { messageValiditySeconds: data.messageValiditySeconds } : {}),
        ...(data.maxSupplierCostPerMessage !== undefined
          ? { maxSupplierCostPerMessage: data.maxSupplierCostPerMessage }
          : {}),
        ...(data.active !== undefined ? { active: data.active } : {}),
      },
      include: { country: true },
    });

    await recordAdminAudit(
      "UPSERT_CUSTOMER_COUNTRY_DLR_POLICY",
      { customerId, mobileCountryId, countryIso2: country.iso2 },
      adminUserId
    );
    return policy;
  },

  async deleteCustomerCountryPolicy(customerId: string, mobileCountryId: string, adminUserId?: string) {
    await prisma.customerCountryDlrPolicy.deleteMany({
      where: { customerId, mobileCountryId },
    });
    await recordAdminAudit("DELETE_CUSTOMER_COUNTRY_DLR_POLICY", { customerId, mobileCountryId }, adminUserId);
    return { deleted: true };
  },

  async upsertCustomerOperatorPolicy(
    customerId: string,
    mobileNetworkId: string,
    data: Record<string, any>,
    adminUserId?: string
  ) {
    const [customer, network] = await Promise.all([
      prisma.customer.findUnique({ where: { id: customerId } }),
      prisma.mobileNetwork.findUnique({ where: { id: mobileNetworkId } }),
    ]);
    if (!customer) throw ApiError.notFound("Customer not found");
    if (!network || !network.mobileCountryId) {
      throw ApiError.badRequest("Operator record not found or is a shared international MCC without country");
    }

    const policy = await prisma.customerOperatorDlrPolicy.upsert({
      where: {
        customerId_mobileNetworkId: { customerId, mobileNetworkId },
      },
      create: {
        customerId,
        mobileCountryId: network.mobileCountryId,
        mobileNetworkId,
        ...(data.targetDlrPercentage !== undefined ? { targetDlrPercentage: data.targetDlrPercentage } : {}),
        ...(data.minimumDlrPercentage !== undefined ? { minimumDlrPercentage: data.minimumDlrPercentage } : {}),
        ...(data.maxAttempts !== undefined ? { maxAttempts: data.maxAttempts } : {}),
        ...(data.maxAlternativeSuppliers !== undefined ? { maxAlternativeSuppliers: data.maxAlternativeSuppliers } : {}),
        ...(data.retryEnabled !== undefined ? { retryEnabled: data.retryEnabled } : {}),
        ...(data.retryDelaySeconds !== undefined ? { retryDelaySeconds: data.retryDelaySeconds } : {}),
        ...(data.backoffStrategy !== undefined ? { backoffStrategy: data.backoffStrategy } : {}),
        ...(data.messageValiditySeconds !== undefined ? { messageValiditySeconds: data.messageValiditySeconds } : {}),
        active: data.active ?? true,
      },
      update: {
        ...(data.targetDlrPercentage !== undefined ? { targetDlrPercentage: data.targetDlrPercentage } : {}),
        ...(data.minimumDlrPercentage !== undefined ? { minimumDlrPercentage: data.minimumDlrPercentage } : {}),
        ...(data.maxAttempts !== undefined ? { maxAttempts: data.maxAttempts } : {}),
        ...(data.maxAlternativeSuppliers !== undefined ? { maxAlternativeSuppliers: data.maxAlternativeSuppliers } : {}),
        ...(data.retryEnabled !== undefined ? { retryEnabled: data.retryEnabled } : {}),
        ...(data.retryDelaySeconds !== undefined ? { retryDelaySeconds: data.retryDelaySeconds } : {}),
        ...(data.backoffStrategy !== undefined ? { backoffStrategy: data.backoffStrategy } : {}),
        ...(data.messageValiditySeconds !== undefined ? { messageValiditySeconds: data.messageValiditySeconds } : {}),
        ...(data.active !== undefined ? { active: data.active } : {}),
      },
      include: { country: true, mobileNetwork: true },
    });

    await recordAdminAudit("UPSERT_CUSTOMER_OPERATOR_DLR_POLICY", { customerId, mobileNetworkId }, adminUserId);
    return policy;
  },

  async deleteCustomerOperatorPolicy(customerId: string, mobileNetworkId: string, adminUserId?: string) {
    await prisma.customerOperatorDlrPolicy.deleteMany({
      where: { customerId, mobileNetworkId },
    });
    await recordAdminAudit("DELETE_CUSTOMER_OPERATOR_DLR_POLICY", { customerId, mobileNetworkId }, adminUserId);
    return { deleted: true };
  },

  /**
   * Country DLR Management (global country targets & batch assignment to selected customers)
   */
  async listCountryPolicies() {
    return prisma.countryDlrPolicy.findMany({
      include: {
        country: true,
      },
      orderBy: { country: { countryName: "asc" } },
    });
  },

  async upsertCountryPolicy(mobileCountryId: string, data: Record<string, any>, adminUserId?: string) {
    const country = await prisma.mobileCountry.findUnique({ where: { id: mobileCountryId } });
    if (!country) throw ApiError.notFound("Country not found");

    const policy = await prisma.countryDlrPolicy.upsert({
      where: { mobileCountryId },
      create: {
        mobileCountryId,
        ...(data.targetDlrPercentage !== undefined ? { targetDlrPercentage: data.targetDlrPercentage } : {}),
        ...(data.minimumDlrPercentage !== undefined ? { minimumDlrPercentage: data.minimumDlrPercentage } : {}),
        ...(data.warningThreshold !== undefined ? { warningThreshold: data.warningThreshold } : {}),
        ...(data.criticalThreshold !== undefined ? { criticalThreshold: data.criticalThreshold } : {}),
        ...(data.measurementWindowHours !== undefined ? { measurementWindowHours: data.measurementWindowHours } : {}),
        ...(data.minimumSampleSize !== undefined ? { minimumSampleSize: data.minimumSampleSize } : {}),
        ...(data.maxAttempts !== undefined ? { maxAttempts: data.maxAttempts } : {}),
        ...(data.maxAlternativeSuppliers !== undefined ? { maxAlternativeSuppliers: data.maxAlternativeSuppliers } : {}),
        ...(data.retryDelaySeconds !== undefined ? { retryDelaySeconds: data.retryDelaySeconds } : {}),
        ...(data.backoffStrategy !== undefined ? { backoffStrategy: data.backoffStrategy } : {}),
        ...(data.messageValiditySeconds !== undefined ? { messageValiditySeconds: data.messageValiditySeconds } : {}),
        ...(data.autoRouteManagement !== undefined ? { autoRouteManagement: data.autoRouteManagement } : {}),
        ...(data.retryEnabled !== undefined ? { retryEnabled: data.retryEnabled } : {}),
        active: data.active ?? true,
      },
      update: {
        ...(data.targetDlrPercentage !== undefined ? { targetDlrPercentage: data.targetDlrPercentage } : {}),
        ...(data.minimumDlrPercentage !== undefined ? { minimumDlrPercentage: data.minimumDlrPercentage } : {}),
        ...(data.warningThreshold !== undefined ? { warningThreshold: data.warningThreshold } : {}),
        ...(data.criticalThreshold !== undefined ? { criticalThreshold: data.criticalThreshold } : {}),
        ...(data.measurementWindowHours !== undefined ? { measurementWindowHours: data.measurementWindowHours } : {}),
        ...(data.minimumSampleSize !== undefined ? { minimumSampleSize: data.minimumSampleSize } : {}),
        ...(data.maxAttempts !== undefined ? { maxAttempts: data.maxAttempts } : {}),
        ...(data.maxAlternativeSuppliers !== undefined ? { maxAlternativeSuppliers: data.maxAlternativeSuppliers } : {}),
        ...(data.retryDelaySeconds !== undefined ? { retryDelaySeconds: data.retryDelaySeconds } : {}),
        ...(data.backoffStrategy !== undefined ? { backoffStrategy: data.backoffStrategy } : {}),
        ...(data.messageValiditySeconds !== undefined ? { messageValiditySeconds: data.messageValiditySeconds } : {}),
        ...(data.autoRouteManagement !== undefined ? { autoRouteManagement: data.autoRouteManagement } : {}),
        ...(data.retryEnabled !== undefined ? { retryEnabled: data.retryEnabled } : {}),
        ...(data.active !== undefined ? { active: data.active } : {}),
      },
      include: { country: true },
    });

    await recordAdminAudit("UPSERT_COUNTRY_DLR_POLICY", { mobileCountryId, countryIso2: country.iso2 }, adminUserId);
    return policy;
  },

  async assignCountryPolicyToCustomers(
    mobileCountryId: string,
    customerIds: string[],
    overrideData?: Record<string, any>,
    adminUserId?: string
  ) {
    const countryPol = await prisma.countryDlrPolicy.findUnique({ where: { mobileCountryId } });
    const base = overrideData || {
      targetDlrPercentage: countryPol ? Number(countryPol.targetDlrPercentage) : 75,
      minimumDlrPercentage: countryPol ? Number(countryPol.minimumDlrPercentage) : 70,
      warningThreshold: countryPol ? Number(countryPol.warningThreshold) : 72,
      criticalThreshold: countryPol ? Number(countryPol.criticalThreshold) : 65,
      measurementWindowHours: countryPol?.measurementWindowHours ?? 24,
      minimumSampleSize: countryPol?.minimumSampleSize ?? 100,
      maxAttempts: countryPol?.maxAttempts ?? 3,
      maxAlternativeSuppliers: countryPol?.maxAlternativeSuppliers ?? 2,
      retryDelaySeconds: countryPol?.retryDelaySeconds ?? 30,
      backoffStrategy: countryPol?.backoffStrategy || "EXPONENTIAL",
      messageValiditySeconds: countryPol?.messageValiditySeconds ?? 1800,
      retryEnabled: countryPol?.retryEnabled ?? true,
    };

    const assigned = [];
    for (const cid of customerIds) {
      const res = await this.upsertCustomerCountryPolicy(cid, mobileCountryId, base, adminUserId);
      assigned.push(res);
    }
    return { count: assigned.length, items: assigned };
  },
};
