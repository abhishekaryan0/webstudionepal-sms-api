import { prisma } from "../../lib/prisma.js";

export const networkOverviewService = {
  async getTopology() {
    // 1. Probe database connectivity and latency
    const dbStartTime = Date.now();
    let databaseStatus: "UP" | "DOWN" = "UP";
    let dbLatencyMs = 0;
    try {
      await prisma.$queryRaw`SELECT 1`;
      dbLatencyMs = Date.now() - dbStartTime;
    } catch (e) {
      databaseStatus = "DOWN";
      dbLatencyMs = Date.now() - dbStartTime;
    }

    // 2. Fetch Downstream Customers & Ingress Entities
    const customers = await prisma.customer.findMany({
      orderBy: { createdAt: "desc" },
      include: {
        _count: {
          select: {
            smppAccounts: true,
            ipWhitelists: true,
            senderIdAssignments: true,
            messages: true,
          },
        },
      },
    });

    // 3. Fetch Upstream Suppliers & Carrier Routes
    const suppliers = await prisma.supplier.findMany({
      orderBy: { createdAt: "asc" },
      include: {
        routes: {
          orderBy: { priority: "asc" },
        },
        connections: true,
        healthLogs: {
          take: 1,
          orderBy: { checkedAt: "desc" },
        },
        _count: {
          select: {
            routes: true,
            connections: true,
            senderIdCompatibilities: true,
          },
        },
      },
    });

    // 4. Fetch Global Statistics
    const [
      totalSmppAccounts,
      activeSmppAccounts,
      totalWhitelistedIps,
      totalMessages,
      deliveredMessages,
      failedMessages,
      totalSenderIds,
      activeSenderIds,
      totalPolicies,
      activePolicies,
      totalRoutes,
    ] = await Promise.all([
      prisma.customerSmppAccount.count().catch(() => 0),
      prisma.customerSmppAccount.count({ where: { accountStatus: "ACTIVE" } }).catch(() => 0),
      prisma.customerIpWhitelist.count({ where: { status: "ACTIVE" } }).catch(() => 0),
      prisma.customerMessage.count().catch(() => 0),
      prisma.customerMessage.count({ where: { status: "DELIVERED" } }).catch(() => 0),
      prisma.customerMessage.count({ where: { status: "FAILED" } }).catch(() => 0),
      prisma.senderId.count().catch(() => 0),
      prisma.senderId.count({ where: { operationalStatus: "ACTIVE", approvalStatus: "APPROVED" } }).catch(() => 0),
      prisma.senderIdSelectionPolicy.count().catch(() => 0),
      prisma.senderIdSelectionPolicy.count({ where: { status: "ACTIVE" } }).catch(() => 0),
      prisma.supplierRoute.count().catch(() => 0),
    ]);

    // 5. Build Memory Metrics
    const memUsage = process.memoryUsage();
    const rssMb = Math.round((memUsage.rss / 1024 / 1024) * 10) / 10;
    const heapUsedMb = Math.round((memUsage.heapUsed / 1024 / 1024) * 10) / 10;
    const heapTotalMb = Math.round((memUsage.heapTotal / 1024 / 1024) * 10) / 10;

    // 6. Map Downstream Nodes
    const downstreamNodes = customers.map((c) => ({
      id: c.id,
      code: c.customerCode,
      name: c.displayName,
      companyName: c.companyName || null,
      country: c.country,
      connectionType: c.connectionType,
      accountStatus: c.accountStatus,
      maximumTps: c.maximumTPS || 50,
      creditLimit: Number(c.creditLimit || 0),
      smppAccountsCount: c._count.smppAccounts,
      whitelistedIpsCount: c._count.ipWhitelists,
      assignedSenderIdsCount: c._count.senderIdAssignments,
      messagesCount: c._count.messages,
      createdAt: c.createdAt.toISOString(),
    }));

    // 7. Map Upstream Carrier Nodes
    const upstreamNodes = suppliers.map((s) => {
      const latestHealth = s.healthLogs?.[0] || null;
      return {
        id: s.id,
        code: s.code,
        name: s.name,
        companyName: s.companyName || null,
        country: s.country,
        protocol: s.protocol,
        status: s.status,
        connectionStatus: s.connectionStatus,
        tpsLimit: s.tpsLimit,
        latencyMs: s.latencyMs || (latestHealth?.latencyMs ?? 0),
        deliverySuccessRate: s.deliverySuccessRate || 100.0,
        defaultCurrency: s.defaultCurrency,
        supportedDestinations: s.supportedDestinations || [],
        routesCount: s._count.routes,
        connectionsCount: s._count.connections,
        activeRoutes: s.routes.map((r) => ({
          id: r.id,
          routeName: r.routeName,
          routeCode: r.routeCode,
          prefix: r.prefix,
          priority: r.priority,
          weight: r.weight,
          costPerSms: Number(r.costPerSms),
          status: r.status,
        })),
        lastHealthCheck: latestHealth
          ? {
              status: latestHealth.status,
              latencyMs: latestHealth.latencyMs,
              checkedAt: latestHealth.checkedAt.toISOString(),
            }
          : null,
      };
    });

    // 8. Map Flat Peering Routes
    const peeringRoutes: Array<{
      id: string;
      routeCode: string;
      routeName: string;
      prefix: string;
      destinationName: string;
      supplierId: string;
      supplierCode: string;
      supplierName: string;
      protocol: string;
      priority: number;
      weight: number;
      costPerSms: number;
      status: string;
    }> = [];

    for (const s of suppliers) {
      for (const r of s.routes) {
        let dest = "International Destination";
        if (r.prefix === "880") dest = "Bangladesh (+880)";
        else if (r.prefix === "977") dest = "Nepal (+977)";
        else if (r.prefix === "91") dest = "India (+91)";
        else if (r.prefix === "65") dest = "Singapore (+65)";
        else if (r.prefix === "1") dest = "North America (+1)";

        peeringRoutes.push({
          id: r.id,
          routeCode: r.routeCode,
          routeName: r.routeName,
          prefix: r.prefix,
          destinationName: dest,
          supplierId: s.id,
          supplierCode: s.code,
          supplierName: s.name,
          protocol: s.protocol,
          priority: r.priority,
          weight: r.weight,
          costPerSms: Number(r.costPerSms),
          status: r.status,
        });
      }
    }

    // 9. Summary Counts
    const activeCustomersCount = customers.filter((c) => c.accountStatus === "ACTIVE").length;
    const activeSuppliersCount = suppliers.filter((s) => s.status === "ACTIVE").length;
    const activeRoutesCount = peeringRoutes.filter((r) => r.status.toLowerCase() === "active").length;

    return {
      timestamp: new Date().toISOString(),
      summary: {
        totalCustomers: customers.length,
        activeCustomers: activeCustomersCount,
        totalSuppliers: suppliers.length,
        activeSuppliers: activeSuppliersCount,
        totalRoutes,
        activeRoutes: activeRoutesCount,
        totalSmppAccounts,
        activeSmppAccounts,
        totalWhitelistedIps,
        totalMessages,
        deliveredMessages,
        failedMessages,
        totalSenderIds,
        activeSenderIds,
        totalPolicies,
        activePolicies,
        dbLatencyMs,
      },
      hub: {
        name: "WebstudioSMS Central Switching Hub",
        location: "Kathmandu Primary NOC & Regional Transit Exchange",
        coreStatus: databaseStatus === "UP" ? "ONLINE" : "DEGRADED",
        databaseStatus,
        dbLatencyMs,
        uptimeSeconds: Math.floor(process.uptime()),
        nodeVersion: process.version,
        processMemory: {
          rssMb,
          heapUsedMb,
          heapTotalMb,
        },
        ingressInterfaces: [
          {
            name: "Downstream SMPP Ingress Listener",
            protocol: "SMPP v3.4",
            port: 2775,
            status: "LISTENING_READY",
            binding: "0.0.0.0:2775",
            description: "Carrier SMSC bind port for downstream wholesale aggregator sessions",
          },
          {
            name: "HTTPS Customer REST API Gateway",
            protocol: "HTTPS / REST",
            port: 443,
            status: "ONLINE",
            binding: "0.0.0.0:443",
            description: "JSON REST API for automated single and bulk message submission",
          },
          {
            name: "Core Switching Management & NOC API",
            protocol: "HTTP / Express",
            port: 5000,
            status: "ONLINE",
            binding: "127.0.0.1:5000",
            description: "Internal administrative microservice and switching telemetry",
          },
        ],
        activeEngines: [
          {
            name: "Least Cost Routing (LCR) Engine",
            code: "LCR_ROUTER",
            description: "Calculates optimum carrier egress path based on destination prefix, cost, and priority",
            status: "ACTIVE",
          },
          {
            name: "Dynamic Sender ID Rotation & Governance",
            code: "SENDER_ROUTER",
            description: "Enforces 7 regulatory gates, concurrency-safe round-robin, and customer authorization",
            status: "ACTIVE",
          },
          {
            name: "3-Way Message ID Correlation Tracker",
            code: "CORRELATION_ENGINE",
            description: "Maps clientMessageId <-> webstudiosmsMessageId <-> carrierMessageId for end-to-end reconciliation",
            status: "ACTIVE",
          },
          {
            name: "Ingress CIDR & IP Whitelist Firewall",
            code: "INGRESS_FIREWALL",
            description: "Enforces customer source IP matching on SMPP TCP connections and HTTPS REST calls",
            status: "ACTIVE",
          },
        ],
      },
      downstreamNodes,
      upstreamNodes,
      peeringRoutes,
    };
  },
};
