import { prisma } from "../../lib/prisma.js";
import { ApiError } from "../../utils/api-error.js";

// In-memory smooth weighted round-robin state per route group (keyed by groupId -> supplierId -> currentWeight)
const weightedRoundRobinState = new Map<string, Map<string, number>>();

function pickSmoothWeightedMember<T extends { supplierId: string; trafficWeight: number; priorityOrder: number }>(
  groupId: string,
  members: T[],
): T | undefined {
  if (members.length === 0) return undefined;
  if (members.length === 1) return members[0];

  let groupWeights = weightedRoundRobinState.get(groupId);
  if (!groupWeights) {
    groupWeights = new Map<string, number>();
    weightedRoundRobinState.set(groupId, groupWeights);
  }

  let totalWeight = 0;
  let bestMember: T = members[0]!;
  let bestWeight = -Infinity;

  for (const m of members) {
    const effectiveWeight = Math.max(1, Number(m.trafficWeight) || 1);
    totalWeight += effectiveWeight;
    const nextCurrent = (groupWeights.get(m.supplierId) || 0) + effectiveWeight;
    groupWeights.set(m.supplierId, nextCurrent);

    if (
      nextCurrent > bestWeight ||
      (nextCurrent === bestWeight && m.priorityOrder < bestMember.priorityOrder)
    ) {
      bestWeight = nextCurrent;
      bestMember = m;
    }
  }

  groupWeights.set(bestMember.supplierId, (groupWeights.get(bestMember.supplierId) || 0) - totalWeight);
  return bestMember;
}

export const routeGroupService = {
  async list(filters?: { country?: string; status?: string }) {
    const where: any = {};
    if (filters?.country && filters.country !== "ALL") {
      where.destinationCountry = filters.country;
    }
    if (filters?.status && filters.status !== "ALL") {
      where.status = filters.status;
    }

    return prisma.routeGroup.findMany({
      where,
      orderBy: { groupCode: "asc" },
      include: {
        members: {
          orderBy: { priorityOrder: "asc" },
          include: {
            supplier: {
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
          },
        },
        _count: {
          select: {
            routingRules: true,
          },
        },
      },
    });
  },

  async getById(id: string) {
    const group = await prisma.routeGroup.findUnique({
      where: { id },
      include: {
        members: {
          orderBy: { priorityOrder: "asc" },
          include: {
            supplier: true,
          },
        },
        routingRules: true,
      },
    });

    if (!group) {
      throw ApiError.notFound("Route group not found");
    }

    return group;
  },

  async create(data: {
    name: string;
    description?: string;
    groupCode?: string;
    destinationCountry?: string;
    strategy?: any;
    status?: any;
    defaultFallback?: string;
    members?: Array<{
      supplierId: string;
      priorityOrder?: number;
      trafficWeight?: number;
      supplierCostReference?: number;
      tpsLimit?: number;
      enabled?: boolean;
    }>;
  }) {
    // Generate unique group code if not provided e.g. RG-NP-01 or RG-101
    let code = data.groupCode?.trim().toUpperCase();
    if (!code) {
      const count = await prisma.routeGroup.count();
      code = `RG-${(100 + count + 1).toString()}`;
    }

    const existing = await prisma.routeGroup.findUnique({ where: { groupCode: code } });
    if (existing) {
      throw ApiError.badRequest(`Route group code '${code}' is already registered`);
    }

    return prisma.routeGroup.create({
      data: {
        groupCode: code,
        name: data.name.trim(),
        description: data.description?.trim(),
        destinationCountry: data.destinationCountry?.trim() || "Global",
        strategy: data.strategy || "PRIORITY_FAILOVER",
        status: data.status || "ACTIVE",
        defaultFallback: data.defaultFallback || "NEXT_ELIGIBLE",
        members: data.members && data.members.length > 0 ? {
          create: data.members.map((m, idx) => ({
            supplierId: m.supplierId,
            priorityOrder: m.priorityOrder ?? (idx + 1),
            trafficWeight: m.trafficWeight ?? 100,
            supplierCostReference: m.supplierCostReference ?? 0.0100,
            tpsLimit: m.tpsLimit ?? 100,
            enabled: m.enabled ?? true,
            failoverEligible: true,
            healthStatus: "HEALTHY",
          })),
        } : undefined,
      },
      include: {
        members: {
          include: { supplier: true },
        },
      },
    });
  },

  async update(id: string, data: {
    name?: string;
    description?: string;
    destinationCountry?: string;
    strategy?: any;
    status?: any;
    defaultFallback?: string;
  }) {
    await this.getById(id);

    return prisma.routeGroup.update({
      where: { id },
      data: {
        ...(data.name ? { name: data.name.trim() } : {}),
        ...(data.description !== undefined ? { description: data.description?.trim() } : {}),
        ...(data.destinationCountry ? { destinationCountry: data.destinationCountry.trim() } : {}),
        ...(data.strategy ? { strategy: data.strategy } : {}),
        ...(data.status ? { status: data.status } : {}),
        ...(data.defaultFallback !== undefined ? { defaultFallback: data.defaultFallback } : {}),
      },
      include: {
        members: {
          include: { supplier: true },
        },
      },
    });
  },

  async delete(id: string) {
    const group = await this.getById(id);
    if (group.routingRules.length > 0) {
      throw ApiError.badRequest(`Cannot delete route group assigned to ${group.routingRules.length} active routing rule(s)`);
    }

    await prisma.routeGroup.delete({ where: { id } });
    return { id, groupCode: group.groupCode, message: "Route group deleted" };
  },

  // Member Management
  async addMember(groupId: string, data: {
    supplierId: string;
    priorityOrder?: number;
    trafficWeight?: number;
    supplierCostReference?: number;
    tpsLimit?: number;
    enabled?: boolean;
    failoverEligible?: boolean;
  }) {
    await this.getById(groupId);

    // Validate supplier exists
    const supplier = await prisma.supplier.findUnique({ where: { id: data.supplierId } });
    if (!supplier) {
      throw ApiError.notFound("Supplier not found in database");
    }

    const existingMember = await prisma.routeGroupMember.findUnique({
      where: {
        routeGroupId_supplierId: {
          routeGroupId: groupId,
          supplierId: data.supplierId,
        },
      },
    });

    if (existingMember) {
      throw ApiError.badRequest("Supplier is already a member of this route group");
    }

    return prisma.routeGroupMember.create({
      data: {
        routeGroupId: groupId,
        supplierId: data.supplierId,
        priorityOrder: data.priorityOrder ?? 1,
        trafficWeight: data.trafficWeight ?? 100,
        supplierCostReference: data.supplierCostReference ?? 0.0100,
        tpsLimit: data.tpsLimit ?? supplier.tpsLimit ?? 100,
        enabled: data.enabled ?? true,
        failoverEligible: data.failoverEligible ?? true,
        healthStatus: supplier.connectionStatus === "CONNECTED" ? "HEALTHY" : "DEGRADED",
      },
      include: {
        supplier: true,
      },
    });
  },

  async updateMember(groupId: string, memberId: string, data: {
    priorityOrder?: number;
    trafficWeight?: number;
    supplierCostReference?: number;
    tpsLimit?: number;
    enabled?: boolean;
    failoverEligible?: boolean;
  }) {
    return prisma.routeGroupMember.update({
      where: { id: memberId },
      data: {
        ...(data.priorityOrder !== undefined ? { priorityOrder: data.priorityOrder } : {}),
        ...(data.trafficWeight !== undefined ? { trafficWeight: data.trafficWeight } : {}),
        ...(data.supplierCostReference !== undefined ? { supplierCostReference: data.supplierCostReference } : {}),
        ...(data.tpsLimit !== undefined ? { tpsLimit: data.tpsLimit } : {}),
        ...(data.enabled !== undefined ? { enabled: data.enabled } : {}),
        ...(data.failoverEligible !== undefined ? { failoverEligible: data.failoverEligible } : {}),
      },
      include: { supplier: true },
    });
  },

  async deleteMember(groupId: string, memberId: string) {
    await prisma.routeGroupMember.delete({
      where: { id: memberId },
    });
    return { memberId, message: "Supplier removed from route group" };
  },

  async toggleMemberStatus(groupId: string, memberId: string, enabled: boolean) {
    return prisma.routeGroupMember.update({
      where: { id: memberId },
      data: { enabled },
      include: { supplier: true },
    });
  },

  async shiftPriority(groupId: string, memberId: string, newPriority: number) {
    return prisma.routeGroupMember.update({
      where: { id: memberId },
      data: { priorityOrder: newPriority },
      include: { supplier: true },
    });
  },

  /**
   * Simulate Route Group Execution
   */
  async simulate(groupId: string, context: { destinationNumber: string; customerId?: string }) {
    const group = await this.getById(groupId);

    const activeMembers = group.members.filter((m) => m.enabled && m.supplier.status === "ACTIVE");
    if (activeMembers.length === 0) {
      return {
        groupCode: group.groupCode,
        groupName: group.name,
        strategy: group.strategy,
        status: "NO_ACTIVE_SUPPLIERS",
        selectedSupplier: null,
        failoverSequence: [],
        reason: "No active or enabled suppliers in this route group",
      };
    }

    let sorted = [...activeMembers];
    let primary = sorted[0];

    if (group.strategy === "WEIGHTED_DISTRIBUTION") {
      // Smooth weighted round-robin across active, enabled carriers
      const picked = pickSmoothWeightedMember(group.id, activeMembers);
      if (picked) {
        primary = picked;
        sorted = [
          picked,
          ...activeMembers
            .filter((m) => m.id !== picked.id)
            .sort((a, b) => a.priorityOrder - b.priorityOrder || Number(a.supplierCostReference) - Number(b.supplierCostReference)),
        ];
      }
    } else if (group.strategy === "LOWEST_COST") {
      sorted.sort((a, b) => Number(a.supplierCostReference) - Number(b.supplierCostReference) || a.priorityOrder - b.priorityOrder);
      primary = sorted[0];
    } else if (group.strategy === "QUALITY_SCORING") {
      const healthRank = (h: string) => (h === "HEALTHY" ? 0 : h === "DEGRADED" ? 1 : 2);
      sorted.sort((a, b) => healthRank(a.healthStatus) - healthRank(b.healthStatus) || a.priorityOrder - b.priorityOrder);
      primary = sorted[0];
    } else {
      // PRIORITY_FAILOVER / MANUAL_PRIORITY
      sorted.sort((a, b) => {
        if (a.priorityOrder !== b.priorityOrder) return a.priorityOrder - b.priorityOrder;
        return Number(a.supplierCostReference) - Number(b.supplierCostReference);
      });
      primary = sorted[0];
    }

    const tierList = sorted.map((m) => ({
      supplierId: m.supplier.id,
      name: m.supplier.name,
      supplierCode: m.supplier.code,
      protocol: m.supplier.protocol,
      priorityOrder: m.priorityOrder,
      priority: m.priorityOrder,
      weight: m.trafficWeight,
      cost: Number(m.supplierCostReference),
      status: m.healthStatus,
      eligible: m.failoverEligible,
      failoverEligible: m.failoverEligible,
    }));

    return {
      groupCode: group.groupCode,
      groupName: group.name,
      strategy: group.strategy,
      status: "READY",
      selectedSupplier: primary
        ? {
            supplierId: primary.supplier.id,
            supplierCode: primary.supplier.code,
            name: primary.supplier.name,
            protocol: primary.supplier.protocol,
            cost: Number(primary.supplierCostReference),
            priorityOrder: primary.priorityOrder,
            priority: primary.priorityOrder,
            weight: primary.trafficWeight,
            health: primary.healthStatus,
          }
        : null,
      selectionReason: primary
        ? `Selected Priority Tier ${primary.priorityOrder} based on ${group.strategy}`
        : "No active carrier in group",
      tierCascade: tierList,
      failoverSequence: tierList,
    };
  },
};
