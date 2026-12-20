import { Request, Response, NextFunction } from "express";
import { monitoringService } from "./monitoring.service.js";

export const monitoringController = {
  async getApiLogs(req: Request, res: Response, next: NextFunction) {
    try {
      const result = await monitoringService.getApiLogs(req.query as Record<string, unknown>);
      res.json({
        success: true,
        message: "API request logs loaded successfully",
        data: result.items,
        pagination: result.pagination,
        filters: result.filters,
      });
    } catch (err) {
      next(err);
    }
  },

  async getSmppLogs(req: Request, res: Response, next: NextFunction) {
    try {
      const result = await monitoringService.getSmppLogs(req.query as Record<string, unknown>);
      res.json({
        success: true,
        message: "SMPP command PDU logs loaded successfully",
        data: result.items,
        pagination: result.pagination,
        filters: result.filters,
      });
    } catch (err) {
      next(err);
    }
  },

  async getSupplierRequestLogs(req: Request, res: Response, next: NextFunction) {
    try {
      const result = await monitoringService.getSupplierRequestLogs(req.query as Record<string, unknown>);
      res.json({
        success: true,
        message: "Supplier request logs loaded successfully",
        data: result.items,
        pagination: result.pagination,
        filters: result.filters,
      });
    } catch (err) {
      next(err);
    }
  },

  async getSystemEvents(req: Request, res: Response, next: NextFunction) {
    try {
      const result = await monitoringService.getSystemEvents(req.query as Record<string, unknown>);
      res.json({
        success: true,
        message: "System events loaded successfully",
        data: result.items,
        pagination: result.pagination,
        filters: result.filters,
      });
    } catch (err) {
      next(err);
    }
  },

  async getAuditLogs(req: Request, res: Response, next: NextFunction) {
    try {
      const result = await monitoringService.getAuditLogs(req.query as Record<string, unknown>);
      res.json({
        success: true,
        message: "Audit logs loaded successfully",
        data: result.items,
        pagination: result.pagination,
        filters: result.filters,
      });
    } catch (err) {
      next(err);
    }
  },

  async getFraudAlerts(_req: Request, res: Response, next: NextFunction) {
    try {
      const data = await monitoringService.getFraudAlerts();
      res.json({
        success: true,
        message: "Fraud monitoring alerts loaded successfully",
        data,
      });
    } catch (err) {
      next(err);
    }
  },

  async resolveFraudAlert(req: Request, res: Response, next: NextFunction) {
    try {
      const id = String(req.params.id);
      const userId = (req as any).user?.id;
      const data = await monitoringService.resolveFraudAlert(id, userId);
      res.json({
        success: true,
        message: "Security alert resolved",
        data,
      });
    } catch (err) {
      next(err);
    }
  },

  async blockCustomerIngress(req: Request, res: Response, next: NextFunction) {
    try {
      const id = String(req.params.id);
      const { customerId } = req.body;
      const userId = (req as any).user?.id;
      const data = await monitoringService.blockCustomerIngress(id, customerId, userId);
      res.json({
        success: true,
        message: "Customer ingress blocked",
        data,
      });
    } catch (err) {
      next(err);
    }
  },
};
