import type { Request, Response } from "express";
import { sendSuccess } from "../../utils/api-response.js";
import { supplierService } from "./supplier.service.js";
import type {
  CreateSupplierInput,
  UpdateSupplierInput,
  ListSuppliersQuery,
} from "./supplier.schema.js";

type IdParams = { id: string };

export const supplierController = {
  async list(_req: Request, res: Response) {
    const query = (res.locals.validated?.query || {}) as ListSuppliersQuery;
    const result = await supplierService.list(query);
    sendSuccess(res, result);
  },

  async getById(req: Request<IdParams>, res: Response) {
    const result = await supplierService.getById(req.params.id);
    sendSuccess(res, result);
  },

  async create(req: Request<unknown, unknown, CreateSupplierInput>, res: Response) {
    const userId = req.user?.id;
    const result = await supplierService.create(req.body, userId);
    sendSuccess(res, result, "Supplier created successfully", 201);
  },

  async update(req: Request<IdParams, unknown, UpdateSupplierInput>, res: Response) {
    const userId = req.user?.id;
    const result = await supplierService.update(req.params.id, req.body, userId);
    sendSuccess(res, result, "Supplier updated successfully");
  },

  async toggleStatus(req: Request<IdParams, unknown, { status: any }>, res: Response) {
    const userId = req.user?.id;
    const result = await supplierService.toggleStatus(req.params.id, req.body.status, userId);
    sendSuccess(res, result, "Supplier status updated successfully");
  },

  async remove(req: Request<IdParams>, res: Response) {
    const userId = req.user?.id;
    const result = await supplierService.delete(req.params.id, userId);
    sendSuccess(res, result, "Supplier deleted successfully");
  },

  async testConnection(req: Request<IdParams>, res: Response) {
    const userId = req.user?.id;
    const result = await supplierService.testConnection(req.params.id, userId);
    sendSuccess(res, result, result.message);
  },

  async getBalance(req: Request<IdParams>, res: Response) {
    const result = await supplierService.getBalance(req.params.id);
    sendSuccess(res, result);
  },

  async getLogs(req: Request<IdParams>, res: Response) {
    const limit = req.query.limit ? parseInt(String(req.query.limit), 10) : 20;
    const result = await supplierService.getLogs(req.params.id, limit);
    sendSuccess(res, result);
  },

  async listAllRates(req: Request, res: Response) {
    const result = await supplierService.listAllRates(req.query as Record<string, unknown>);
    res.json({
      success: true,
      message: "All supplier buy rates retrieved successfully",
      data: result.items,
      pagination: result.pagination,
    });
  },
};
