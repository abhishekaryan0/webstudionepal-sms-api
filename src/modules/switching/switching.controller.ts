import { Request, Response, NextFunction } from "express";
import { prisma } from "../../lib/prisma.js";
import { routingEngineService } from "./routing-engine.service.js";
import { routeGroupService } from "./route-group.service.js";
import { failoverService } from "./failover.service.js";
import { destinationResolverService } from "./destination-resolver.service.js";
import { operatorMasterService } from "./operator-master.service.js";
import { trafficService } from "./traffic.service.js";

export const switchingController = {
  // 1. ROUTING RULES
  async getRules(req: Request, res: Response, next: NextFunction) {
    try {
      const result = await routingEngineService.list(req.query as Record<string, unknown>);
      res.json({
        success: true,
        message: "Routing rules loaded",
        data: result.items,
        pagination: result.pagination,
        filters: result.filters,
      });
    } catch (err) {
      next(err);
    }
  },

  async getRuleById(req: Request, res: Response, next: NextFunction) {
    try {
      const data = await routingEngineService.getById(String(req.params.id));
      res.json({ success: true, message: "Routing rule loaded", data });
    } catch (err) {
      next(err);
    }
  },

  async createRule(req: Request, res: Response, next: NextFunction) {
    try {
      const auditContext = {
        userId: (req as any).user?.userId || (req as any).user?.id,
        ipAddress: req.ip,
        userAgent: req.get("user-agent"),
      };
      const data = await routingEngineService.create(req.body, auditContext);
      res.status(201).json({ success: true, message: "Routing rule created successfully", data });
    } catch (err) {
      next(err);
    }
  },

  async updateRule(req: Request, res: Response, next: NextFunction) {
    try {
      const auditContext = {
        userId: (req as any).user?.userId || (req as any).user?.id,
        ipAddress: req.ip,
        userAgent: req.get("user-agent"),
      };
      const data = await routingEngineService.update(String(req.params.id), req.body, auditContext);
      res.json({ success: true, message: "Routing rule updated successfully", data });
    } catch (err) {
      next(err);
    }
  },

  async deleteRule(req: Request, res: Response, next: NextFunction) {
    try {
      const auditContext = {
        userId: (req as any).user?.userId || (req as any).user?.id,
        ipAddress: req.ip,
        userAgent: req.get("user-agent"),
      };
      const data = await routingEngineService.delete(String(req.params.id), auditContext);
      res.json({ success: true, message: "Routing rule deleted", data });
    } catch (err) {
      next(err);
    }
  },

  async deleteRuleCondition(req: Request, res: Response, next: NextFunction) {
    try {
      const auditContext = {
        userId: (req as any).user?.userId || (req as any).user?.id,
        ipAddress: req.ip,
        userAgent: req.get("user-agent"),
      };
      const data = await routingEngineService.deleteCondition(
        String(req.params.id),
        String(req.params.conditionId),
        auditContext
      );
      res.json({ success: true, message: "Routing condition deleted", data });
    } catch (err) {
      next(err);
    }
  },

  async toggleRuleStatus(req: Request, res: Response, next: NextFunction) {
    try {
      const { status } = req.body;
      const auditContext = {
        userId: (req as any).user?.userId || (req as any).user?.id,
        ipAddress: req.ip,
        userAgent: req.get("user-agent"),
      };
      const data = await routingEngineService.toggleStatus(String(req.params.id), status, auditContext);
      res.json({ success: true, message: `Routing rule ${String(data.status).toLowerCase()}`, data });
    } catch (err) {
      next(err);
    }
  },

  async simulateRoute(req: Request, res: Response, next: NextFunction) {
    try {
      const hasManualMcc = Boolean(req.body?.mcc && String(req.body.mcc).trim());
      const data = await routingEngineService.simulate({
        ...req.body,
        isSimulation: true,
        metadataSource: hasManualMcc ? req.body.metadataSource || "SIMULATOR_MANUAL" : req.body.metadataSource,
        metadataStatus: hasManualMcc ? "SIMULATED" : req.body.metadataStatus,
      });
      res.json({ success: true, message: "Route simulation evaluated", data });
    } catch (err) {
      next(err);
    }
  },

  // 2. ROUTE GROUPS
  async getRouteGroups(req: Request, res: Response, next: NextFunction) {
    try {
      const country = req.query.country ? String(req.query.country) : undefined;
      const status = req.query.status ? String(req.query.status) : undefined;
      const data = await routeGroupService.list({ country, status });
      res.json({ success: true, message: "Route groups loaded", data });
    } catch (err) {
      next(err);
    }
  },

  async getRouteGroupById(req: Request, res: Response, next: NextFunction) {
    try {
      const data = await routeGroupService.getById(String(req.params.id));
      res.json({ success: true, message: "Route group loaded", data });
    } catch (err) {
      next(err);
    }
  },

  async createRouteGroup(req: Request, res: Response, next: NextFunction) {
    try {
      const data = await routeGroupService.create(req.body);
      res.status(201).json({ success: true, message: "Route group created successfully", data });
    } catch (err) {
      next(err);
    }
  },

  async updateRouteGroup(req: Request, res: Response, next: NextFunction) {
    try {
      const data = await routeGroupService.update(String(req.params.id), req.body);
      res.json({ success: true, message: "Route group updated successfully", data });
    } catch (err) {
      next(err);
    }
  },

  async deleteRouteGroup(req: Request, res: Response, next: NextFunction) {
    try {
      const data = await routeGroupService.delete(String(req.params.id));
      res.json({ success: true, message: "Route group deleted", data });
    } catch (err) {
      next(err);
    }
  },

  async addRouteGroupMember(req: Request, res: Response, next: NextFunction) {
    try {
      const data = await routeGroupService.addMember(String(req.params.id), req.body);
      res.status(201).json({ success: true, message: "Supplier added to route group", data });
    } catch (err) {
      next(err);
    }
  },

  async updateRouteGroupMember(req: Request, res: Response, next: NextFunction) {
    try {
      const data = await routeGroupService.updateMember(
        String(req.params.id || ""),
        String(req.params.memberId),
        req.body
      );
      res.json({ success: true, message: "Route group member updated", data });
    } catch (err) {
      next(err);
    }
  },

  async deleteRouteGroupMember(req: Request, res: Response, next: NextFunction) {
    try {
      const data = await routeGroupService.deleteMember(
        String(req.params.id || ""),
        String(req.params.memberId)
      );
      res.json({ success: true, message: "Supplier removed from route group", data });
    } catch (err) {
      next(err);
    }
  },

  async toggleMemberStatus(req: Request, res: Response, next: NextFunction) {
    try {
      const { enabled } = req.body;
      const data = await routeGroupService.toggleMemberStatus(
        String(req.params.id || ""),
        String(req.params.memberId),
        Boolean(enabled)
      );
      res.json({ success: true, message: `Supplier member ${enabled ? "enabled" : "disabled"}`, data });
    } catch (err) {
      next(err);
    }
  },

  async shiftMemberPriority(req: Request, res: Response, next: NextFunction) {
    try {
      const { priority, direction } = req.body;
      const memberId = String(req.params.memberId);
      let newPriority = Number(priority);

      if (isNaN(newPriority) && direction) {
        const member = await prisma.routeGroupMember.findUnique({ where: { id: memberId } });
        const cur = member?.priorityOrder || 1;
        newPriority = direction === "UP" ? Math.max(1, cur - 1) : cur + 1;
      }
      if (isNaN(newPriority)) newPriority = 1;

      const data = await routeGroupService.shiftPriority(
        String(req.params.id || ""),
        memberId,
        newPriority
      );
      res.json({ success: true, message: "Priority updated", data });
    } catch (err) {
      next(err);
    }
  },

  async simulateRouteGroup(req: Request, res: Response, next: NextFunction) {
    try {
      const data = await routeGroupService.simulate(String(req.params.id), req.body);
      res.json({ success: true, message: "Route group simulation evaluated", data });
    } catch (err) {
      next(err);
    }
  },

  // 3. FAILOVER
  async getFailoverPolicies(_req: Request, res: Response, next: NextFunction) {
    try {
      const data = await failoverService.getPolicies();
      res.json({ success: true, message: "Failover policies loaded", data });
    } catch (err) {
      next(err);
    }
  },

  async updateFailoverPolicy(req: Request, res: Response, next: NextFunction) {
    try {
      const data = await failoverService.updatePolicy(String(req.params.id), req.body);
      res.json({ success: true, message: "Failover policy updated", data });
    } catch (err) {
      next(err);
    }
  },

  async getFailoverEvents(req: Request, res: Response, next: NextFunction) {
    try {
      const result = await failoverService.getFailoverEvents(req.query as Record<string, unknown>);
      res.json({
        success: true,
        message: "Failover events loaded",
        data: result.items,
        pagination: result.pagination,
      });
    } catch (err) {
      next(err);
    }
  },

  // 4. DESTINATION RESOLUTION
  async resolveDestination(req: Request, res: Response, next: NextFunction) {
    try {
      const { destination } = req.body;
      const data = await destinationResolverService.resolve(String(destination || ""));
      res.json({ success: true, message: "Destination resolved", data });
    } catch (err) {
      next(err);
    }
  },

  async getCountries(_req: Request, res: Response, next: NextFunction) {
    try {
      const data = await destinationResolverService.getCountries();
      res.json({ success: true, message: "Mobile countries loaded", data });
    } catch (err) {
      next(err);
    }
  },

  async getNetworks(req: Request, res: Response, next: NextFunction) {
    try {
      const countryId = req.query.countryId ? String(req.query.countryId) : undefined;
      const data = await destinationResolverService.getNetworks(countryId);
      res.json({ success: true, message: "Mobile networks loaded", data });
    } catch (err) {
      next(err);
    }
  },

  async getPrefixes(req: Request, res: Response, next: NextFunction) {
    try {
      const limit = req.query.limit ? parseInt(String(req.query.limit), 10) : 100;
      const data = await destinationResolverService.getPrefixes(limit);
      res.json({ success: true, message: "Mobile number prefixes loaded", data });
    } catch (err) {
      next(err);
    }
  },

  // 5. TRAFFIC
  async getTrafficSummary(_req: Request, res: Response, next: NextFunction) {
    try {
      const data = await trafficService.getSummary();
      res.json({ success: true, message: "Traffic telemetry summary loaded", data });
    } catch (err) {
      next(err);
    }
  },

  async getTrafficMessages(req: Request, res: Response, next: NextFunction) {
    try {
      const page = req.query.page ? parseInt(String(req.query.page), 10) : 1;
      const limit = req.query.limit ? parseInt(String(req.query.limit), 10) : 50;
      const search = req.query.search ? String(req.query.search) : undefined;
      const customerId = req.query.customerId ? String(req.query.customerId) : undefined;
      const supplierId = req.query.supplierId ? String(req.query.supplierId) : undefined;
      const status = req.query.status ? String(req.query.status) : undefined;
      const destination = req.query.destination ? String(req.query.destination) : undefined;
      const senderId = req.query.senderId ? String(req.query.senderId) : undefined;
      const content = req.query.content ? String(req.query.content) : undefined;
      const revealNumbers = req.query.revealNumbers === "true";

      const data = await trafficService.getMessages({
        page,
        limit,
        search,
        customerId,
        supplierId,
        status,
        destination,
        senderId,
        content,
        revealNumbers,
      });

      res.json({ success: true, message: "Traffic messages loaded", data });
    } catch (err) {
      next(err);
    }
  },

  async getMessageDetails(req: Request, res: Response, next: NextFunction) {
    try {
      const reveal = req.query.reveal === "true";
      const data = await trafficService.getMessageDetails(String(req.params.id), reveal);
      res.json({ success: true, message: "Message details loaded", data });
    } catch (err) {
      next(err);
    }
  },

  // 6. OPERATOR MASTER DATABASE (ITU-T E.212)
  async getOperatorMasterCountries(req: Request, res: Response, next: NextFunction) {
    try {
      const search = req.query.search ? String(req.query.search) : undefined;
      const activeOnly = req.query.activeOnly !== "false";
      const data = await operatorMasterService.listCountries({ search, activeOnly });
      res.json({ success: true, message: "Operator master countries loaded", data });
    } catch (err) {
      next(err);
    }
  },

  async getOperatorMasterCountryOperators(req: Request, res: Response, next: NextFunction) {
    try {
      const countryId = String(req.params.countryId);
      const search = req.query.search ? String(req.query.search) : undefined;
      const mcc = req.query.mcc ? String(req.query.mcc) : undefined;
      const includeInactive = req.query.includeInactive === "true";
      const page = req.query.page ? parseInt(String(req.query.page), 10) : 1;
      const limit = req.query.limit ? parseInt(String(req.query.limit), 10) : 100;

      const data = await operatorMasterService.getCountryOperators(countryId, {
        search,
        mcc,
        includeInactive,
        page,
        limit,
      });
      res.json({ success: true, message: "Country operators loaded", data });
    } catch (err) {
      next(err);
    }
  },

  async searchOperatorMasterOperators(req: Request, res: Response, next: NextFunction) {
    try {
      const search = req.query.search ? String(req.query.search) : undefined;
      const mcc = req.query.mcc ? String(req.query.mcc) : undefined;
      const mnc = req.query.mnc ? String(req.query.mnc) : undefined;
      const countryId = req.query.countryId ? String(req.query.countryId) : undefined;
      const assignmentStatus = req.query.assignmentStatus ? String(req.query.assignmentStatus) : undefined;
      const includeInactive = req.query.includeInactive === "true";
      const page = req.query.page ? parseInt(String(req.query.page), 10) : 1;
      const limit = req.query.limit ? parseInt(String(req.query.limit), 10) : 50;

      const data = await operatorMasterService.searchOperators({
        search,
        mcc,
        mnc,
        countryId,
        assignmentStatus,
        includeInactive,
        page,
        limit,
      });
      res.json({ success: true, message: "Operators loaded", data });
    } catch (err) {
      next(err);
    }
  },

  async toggleOperatorMasterStatus(req: Request, res: Response, next: NextFunction) {
    try {
      const { isActive } = req.body;
      const userId = (req as any).user?.userId || (req as any).user?.id;
      const data = await operatorMasterService.toggleOperatorStatus(
        String(req.params.id),
        Boolean(isActive),
        userId
      );
      res.json({ success: true, message: `Operator master record ${isActive ? "activated" : "deactivated"}`, data });
    } catch (err) {
      next(err);
    }
  },

  async getOperatorMasterSyncStatus(_req: Request, res: Response, next: NextFunction) {
    try {
      const data = await operatorMasterService.getSyncStatus();
      res.json({ success: true, message: "Operator master sync status loaded", data });
    } catch (err) {
      next(err);
    }
  },

  async previewOperatorMasterImport(req: Request, res: Response, next: NextFunction) {
    try {
      const data = await operatorMasterService.previewImport(req.body);
      res.json({ success: true, message: "Operator master import preview generated", data });
    } catch (err) {
      next(err);
    }
  },

  async applyOperatorMasterImport(req: Request, res: Response, next: NextFunction) {
    try {
      const userId = (req as any).user?.userId || (req as any).user?.id;
      const data = await operatorMasterService.applyImport(req.body, userId);
      res.json({ success: true, message: "Operator master dataset synchronized", data });
    } catch (err) {
      next(err);
    }
  },
};
