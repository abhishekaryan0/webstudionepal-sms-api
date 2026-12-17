import { prisma } from "../../lib/prisma.js";

export interface MetricsWindowQuery {
  window?: "1h" | "6h" | "24h" | "7d" | "custom";
  from?: string;
  to?: string;
  customerId?: string;
  countryIso?: string;
  mobileCountryId?: string;
  supplierId?: string;
}

export interface RouteQualityWeights {
  dlr: number;
  availability: number;
  latency: number;
  cost: number;
  errorRate: number;
}

const DEFAULT_WEIGHTS: RouteQualityWeights = {
  dlr: 50,
  availability: 20,
  latency: 10,
  cost: 10,
  errorRate: 10,
};

function resolveWindowDates(query?: MetricsWindowQuery): { fromDate: Date; toDate: Date } {
  const toDate = query?.to ? new Date(query.to) : new Date();
  if (query?.window === "custom" && query?.from) {
    return { fromDate: new Date(query.from), toDate };
  }
  const hoursMap: Record<string, number> = {
    "1h": 1,
    "6h": 6,
    "24h": 24,
    "7d": 168,
  };
  const hours = hoursMap[query?.window || "24h"] || 24;
  return { fromDate: new Date(toDate.getTime() - hours * 3600 * 1000), toDate };
}

function computeDlrBreakdown(messages: Array<{
  status: string;
  dlrStatus: string | null;
  logicalStatus: string | null;
  currentAttempt: number;
  rate: any;
  cost: any;
  totalSupplierCost: any;
  retrySupplierCost: any;
  createdAt: Date;
  deliveredAt: Date | null;
  dlrTimestamp: Date | null;
}>) {
  let submittedCount = 0;
  let deliveredCount = 0;
  let undeliveredCount = 0;
  let expiredCount = 0;
  let rejectedCount = 0;
  let pendingCount = 0;
  let unknownCount = 0;
  let missingDlrCount = 0;
  let retriedCount = 0;
  let recoveredCount = 0;
  let revenue = 0;
  let totalSupplierCost = 0;
  let retrySupplierCost = 0;
  let deliveryLatencyTotalMs = 0;
  let deliveryLatencyCount = 0;

  for (const m of messages) {
    submittedCount++;
    revenue += Number(m.rate || 0);
    const msgTotalSupCost = Number(m.totalSupplierCost || 0) > 0 ? Number(m.totalSupplierCost) : Number(m.cost || 0);
    totalSupplierCost += msgTotalSupCost;
    retrySupplierCost += Number(m.retrySupplierCost || 0);

    if (m.currentAttempt > 1) {
      retriedCount++;
      if (m.status === "DELIVERED") {
        recoveredCount++;
      }
    }

    const upperDlr = (m.dlrStatus || "").toUpperCase();
    const upperLogical = (m.logicalStatus || "").toUpperCase();

    if (m.status === "DELIVERED") {
      deliveredCount++;
      const delAt = m.deliveredAt || m.dlrTimestamp;
      if (delAt) {
        deliveryLatencyTotalMs += Math.max(0, delAt.getTime() - m.createdAt.getTime());
        deliveryLatencyCount++;
      }
    } else if (upperDlr === "EXPIRED" || upperLogical === "EXPIRED") {
      expiredCount++;
    } else if (m.status === "REJECTED" || upperLogical === "REJECTED") {
      rejectedCount++;
    } else if (m.status === "FAILED" || m.status === "UNDELIVERED") {
      undeliveredCount++;
    } else if (upperLogical === "SUBMISSION_UNKNOWN") {
      unknownCount++;
    } else if (["ACCEPTED", "SUBMITTED"].includes(m.status)) {
      pendingCount++;
      missingDlrCount++;
    } else {
      unknownCount++;
    }
  }

  const terminalOutcomes = deliveredCount + undeliveredCount + expiredCount + rejectedCount;
  const dlrPercentage = terminalOutcomes > 0 ? Number(((deliveredCount / terminalOutcomes) * 100).toFixed(2)) : 0;
  const reportingCoverage = submittedCount > 0 ? Number(((terminalOutcomes / submittedCount) * 100).toFixed(2)) : 0;
  const retryRecoveryRate = retriedCount > 0 ? Number(((recoveredCount / retriedCount) * 100).toFixed(2)) : 0;
  const finalFailureRate =
    terminalOutcomes > 0
      ? Number((((undeliveredCount + expiredCount + rejectedCount) / terminalOutcomes) * 100).toFixed(2))
      : 0;
  const avgDeliveryLatencyMs =
    deliveryLatencyCount > 0 ? Math.round(deliveryLatencyTotalMs / deliveryLatencyCount) : 0;
  const grossProfit = Number((revenue - totalSupplierCost).toFixed(4));
  const marginPercentage = revenue > 0 ? Number(((grossProfit / revenue) * 100).toFixed(2)) : 0;

  return {
    submittedCount,
    deliveredCount,
    undeliveredCount,
    expiredCount,
    rejectedCount,
    pendingCount,
    unknownCount,
    missingDlrCount,
    terminalOutcomes,
    retriedCount,
    recoveredCount,
    dlrPercentage,
    reportingCoverage,
    retryRecoveryRate,
    finalFailureRate,
    avgDeliveryLatencyMs,
    revenue: Number(revenue.toFixed(4)),
    totalSupplierCost: Number(totalSupplierCost.toFixed(4)),
    retrySupplierCost: Number(retrySupplierCost.toFixed(4)),
    grossProfit,
    marginPercentage,
  };
}

export const dlrMetricsService = {
  /**
   * Customer-isolated DLR metrics (never mixes customer-specific stats with global stats).
   */
  async getCustomerMetrics(query?: MetricsWindowQuery) {
    const { fromDate, toDate } = resolveWindowDates(query);
    const where: any = {
      createdAt: { gte: fromDate, lte: toDate },
    };
    if (query?.customerId && query.customerId !== "ALL") {
      where.customerId = query.customerId;
    }

    const [customers, messages] = await Promise.all([
      prisma.customer.findMany({
        select: {
          id: true,
          customerCode: true,
          displayName: true,
          companyName: true,
          retryEnrollment: { select: { enabled: true, status: true } },
          dlrPolicy: { select: { targetDlrPercentage: true, minimumDlrPercentage: true } },
        },
      }),
      prisma.customerMessage.findMany({
        where,
        select: {
          customerId: true,
          status: true,
          dlrStatus: true,
          logicalStatus: true,
          currentAttempt: true,
          rate: true,
          cost: true,
          totalSupplierCost: true,
          retrySupplierCost: true,
          createdAt: true,
          deliveredAt: true,
          dlrTimestamp: true,
        },
      }),
    ]);

    const grouped = new Map<string, typeof messages>();
    for (const m of messages) {
      const arr = grouped.get(m.customerId) || [];
      arr.push(m);
      grouped.set(m.customerId, arr);
    }

    const items = customers
      .filter((c) => !query?.customerId || query.customerId === "ALL" || c.id === query.customerId)
      .map((c) => {
        const rows = grouped.get(c.id) || [];
        const metrics = computeDlrBreakdown(rows);
        const targetDlr = c.dlrPolicy ? Number(c.dlrPolicy.targetDlrPercentage) : 75;
        return {
          customerId: c.id,
          customerCode: c.customerCode,
          customerName: c.companyName || c.displayName,
          intelligentRetryEnabled: Boolean(c.retryEnrollment?.enabled && c.retryEnrollment?.status === "ENABLED"),
          targetDlrPercentage: targetDlr,
          ...metrics,
          meetsTarget: metrics.terminalOutcomes > 0 ? metrics.dlrPercentage >= targetDlr : true,
        };
      });

    return {
      window: { from: fromDate.toISOString(), to: toDate.toISOString() },
      items,
    };
  },

  /**
   * Country-level DLR metrics calculated over unique logical messages (retry attempts do NOT inflate counts).
   */
  async getCountryMetrics(query?: MetricsWindowQuery) {
    const { fromDate, toDate } = resolveWindowDates(query);
    const where: any = {
      createdAt: { gte: fromDate, lte: toDate },
    };
    if (query?.customerId && query.customerId !== "ALL") {
      where.customerId = query.customerId;
    }

    const [countryPolicies, countries, messages] = await Promise.all([
      prisma.countryDlrPolicy.findMany({ include: { country: true } }),
      prisma.mobileCountry.findMany({ where: { active: true }, select: { id: true, countryName: true, iso2: true, mcc: true } }),
      prisma.customerMessage.findMany({
        where,
        select: {
          countryIso: true,
          mobileCountryId: true,
          status: true,
          dlrStatus: true,
          logicalStatus: true,
          currentAttempt: true,
          rate: true,
          cost: true,
          totalSupplierCost: true,
          retrySupplierCost: true,
          createdAt: true,
          deliveredAt: true,
          dlrTimestamp: true,
        },
      }),
    ]);

    const policyByCountryId = new Map(countryPolicies.map((p) => [p.mobileCountryId, p]));
    const countryById = new Map(countries.map((c) => [c.id, c]));
    const countryByNameOrIso = new Map<string, (typeof countries)[number]>();
    for (const c of countries) {
      countryByNameOrIso.set(c.countryName.toLowerCase(), c);
      countryByNameOrIso.set(c.iso2.toLowerCase(), c);
    }

    const grouped = new Map<string, { label: string; iso2: string; mobileCountryId: string | null; rows: typeof messages }>();
    for (const p of countryPolicies) {
      grouped.set(p.country.countryName, {
        label: p.country.countryName,
        iso2: p.country.iso2,
        mobileCountryId: p.mobileCountryId,
        rows: [],
      });
    }

    for (const m of messages) {
      const matched =
        (m.mobileCountryId ? countryById.get(m.mobileCountryId) : undefined) ||
        (m.countryIso ? countryByNameOrIso.get(m.countryIso.toLowerCase()) : undefined);
      const key = matched?.countryName || m.countryIso || "Unknown / International";
      const existing = grouped.get(key) || {
        label: key,
        iso2: matched?.iso2 || "XX",
        mobileCountryId: matched?.id || m.mobileCountryId || null,
        rows: [],
      };
      existing.rows.push(m);
      grouped.set(key, existing);
    }

    const items = Array.from(grouped.values()).map((g) => {
      const pol = g.mobileCountryId ? policyByCountryId.get(g.mobileCountryId) : undefined;
      const metrics = computeDlrBreakdown(g.rows);
      const targetDlr = pol ? Number(pol.targetDlrPercentage) : 75;
      const minDlr = pol ? Number(pol.minimumDlrPercentage) : 70;
      const minSample = pol?.minimumSampleSize ?? 100;
      return {
        countryName: g.label,
        iso2: g.iso2,
        mobileCountryId: g.mobileCountryId,
        targetDlrPercentage: targetDlr,
        minimumDlrPercentage: minDlr,
        minimumSampleSize: minSample,
        sampleConfidenceReached: metrics.terminalOutcomes >= minSample,
        ...metrics,
        healthStatus:
          metrics.terminalOutcomes < minSample
            ? "LOW_SAMPLE"
            : metrics.dlrPercentage >= targetDlr
            ? "HEALTHY"
            : metrics.dlrPercentage >= minDlr
            ? "WARNING"
            : "CRITICAL",
      };
    });

    items.sort((a, b) => b.submittedCount - a.submittedCount);
    return {
      window: { from: fromDate.toISOString(), to: toDate.toISOString() },
      items,
    };
  },

  /**
   * Supplier DLR performance per supplier (from actual SupplierAttempt records).
   */
  async getSupplierMetrics(query?: MetricsWindowQuery) {
    const { fromDate, toDate } = resolveWindowDates(query);
    const attemptWhere: any = {
      createdAt: { gte: fromDate, lte: toDate },
    };
    if (query?.supplierId && query.supplierId !== "ALL") {
      attemptWhere.supplierId = query.supplierId;
    }
    if (query?.customerId && query.customerId !== "ALL") {
      attemptWhere.message = { customerId: query.customerId };
    }

    const [suppliers, attempts] = await Promise.all([
      prisma.supplier.findMany({
        select: {
          id: true,
          code: true,
          name: true,
          country: true,
          protocol: true,
          status: true,
          connectionStatus: true,
        },
      }),
      prisma.supplierAttempt.findMany({
        where: attemptWhere,
        select: {
          supplierId: true,
          status: true,
          deliveryStatus: true,
          latencyMs: true,
          cost: true,
          isFinal: true,
          message: {
            select: { status: true, countryIso: true },
          },
        },
      }),
    ]);

    const grouped = new Map<string, typeof attempts>();
    for (const a of attempts) {
      const arr = grouped.get(a.supplierId) || [];
      arr.push(a);
      grouped.set(a.supplierId, arr);
    }

    const items = suppliers.map((s) => {
      const rows = grouped.get(s.id) || [];
      let totalAttempts = 0;
      let acceptedCount = 0;
      let deliveredCount = 0;
      let failedCount = 0;
      let pendingCount = 0;
      let latencySum = 0;
      let latencyCount = 0;
      let costSum = 0;

      for (const r of rows) {
        totalAttempts++;
        costSum += Number(r.cost || 0);
        if (r.latencyMs !== null && r.latencyMs !== undefined) {
          latencySum += r.latencyMs;
          latencyCount++;
        }
        if (r.status === "SUCCESS") acceptedCount++;

        const effDelivery = (r.deliveryStatus || "").toUpperCase();
        if (effDelivery === "DELIVERED" || (!effDelivery && r.message.status === "DELIVERED" && r.status === "SUCCESS")) {
          deliveredCount++;
        } else if (
          ["UNDELIVERABLE", "EXPIRED", "REJECTED"].includes(effDelivery) ||
          r.status === "FAILED" ||
          r.status === "TIMEOUT"
        ) {
          failedCount++;
        } else {
          pendingCount++;
        }
      }

      const terminal = deliveredCount + failedCount;
      const dlrPercentage = terminal > 0 ? Number(((deliveredCount / terminal) * 100).toFixed(2)) : 0;
      const acceptanceRate = totalAttempts > 0 ? Number(((acceptedCount / totalAttempts) * 100).toFixed(2)) : 0;
      const errorRate = totalAttempts > 0 ? Number(((failedCount / totalAttempts) * 100).toFixed(2)) : 0;
      const avgLatencyMs = latencyCount > 0 ? Math.round(latencySum / latencyCount) : 0;
      const avgCost = totalAttempts > 0 ? Number((costSum / totalAttempts).toFixed(6)) : 0;

      return {
        supplierId: s.id,
        supplierCode: s.code,
        supplierName: s.name,
        country: s.country,
        protocol: s.protocol,
        status: s.status,
        connectionStatus: s.connectionStatus,
        totalAttempts,
        acceptedCount,
        deliveredCount,
        failedCount,
        pendingCount,
        terminalOutcomes: terminal,
        dlrPercentage,
        acceptanceRate,
        errorRate,
        avgLatencyMs,
        avgCost,
        totalCost: Number(costSum.toFixed(4)),
      };
    });

    items.sort((a, b) => b.totalAttempts - a.totalAttempts);
    return {
      window: { from: fromDate.toISOString(), to: toDate.toISOString() },
      items,
    };
  },

  /**
   * Score candidate suppliers using configurable weights & statistical confidence (minimum sample size).
   */
  async scoreSuppliersForRoute(
    candidateSupplierIds: string[],
    options?: {
      minimumSampleSize?: number;
      weights?: Partial<RouteQualityWeights>;
    }
  ): Promise<Map<string, { score: number; dlrPercentage: number; sampleSize: number; avgCost: number; avgLatencyMs: number }>> {
    const weights: RouteQualityWeights = { ...DEFAULT_WEIGHTS, ...(options?.weights || {}) };
    const minSample = options?.minimumSampleSize ?? 20;
    const metricsRes = await this.getSupplierMetrics({ window: "24h" });
    const metricsMap = new Map(metricsRes.items.map((m) => [m.supplierId, m]));

    const scores = new Map<string, { score: number; dlrPercentage: number; sampleSize: number; avgCost: number; avgLatencyMs: number }>();

    for (const supId of candidateSupplierIds) {
      const m = metricsMap.get(supId);
      if (!m) {
        scores.set(supId, { score: 50, dlrPercentage: 0, sampleSize: 0, avgCost: 0.005, avgLatencyMs: 100 });
        continue;
      }

      // Statistical confidence: blend observed DLR with neutral prior (75%) when below minimumSampleSize
      const confidence = Math.min(1, m.terminalOutcomes / Math.max(1, minSample));
      const effectiveDlr = m.terminalOutcomes > 0 ? m.dlrPercentage * confidence + 75 * (1 - confidence) : 75;
      const availabilityScore = m.status === "ACTIVE" ? (m.connectionStatus === "CONNECTED" ? 100 : 75) : 0;
      const latencyScore = m.avgLatencyMs > 0 ? Math.max(0, 100 - m.avgLatencyMs / 25) : 85;
      const costScore = m.avgCost > 0 ? Math.max(0, 100 - m.avgCost * 5000) : 80;
      const errorScore = Math.max(0, 100 - m.errorRate);

      const totalWeight = Math.max(
        1,
        weights.dlr + weights.availability + weights.latency + weights.cost + weights.errorRate
      );
      const weightedScore =
        (effectiveDlr * weights.dlr +
          availabilityScore * weights.availability +
          latencyScore * weights.latency +
          costScore * weights.cost +
          errorScore * weights.errorRate) /
        totalWeight;

      scores.set(supId, {
        score: Number(weightedScore.toFixed(2)),
        dlrPercentage: m.dlrPercentage,
        sampleSize: m.terminalOutcomes,
        avgCost: m.avgCost,
        avgLatencyMs: m.avgLatencyMs,
      });
    }

    return scores;
  },
};
