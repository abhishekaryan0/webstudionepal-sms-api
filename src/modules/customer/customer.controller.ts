import { Request, Response } from "express";
import { customerService } from "./customer.service.js";
import { sendSuccess } from "../../utils/api-response.js";

type IdParams = { id: string; credentialId?: string; ipId?: string };

export const customerController = {
  async list(req: Request, res: Response) {
    const query = req.query as any;
    const result = await customerService.list(query);
    sendSuccess(res, result);
  },

  async getById(req: Request<IdParams>, res: Response) {
    const result = await customerService.getById(req.params.id);
    sendSuccess(res, result);
  },

  async create(req: Request, res: Response) {
    const userId = req.user?.id;
    const result = await customerService.create(req.body, userId);
    sendSuccess(res, result, "Customer created successfully", 201);
  },

  async update(req: Request<IdParams>, res: Response) {
    const userId = req.user?.id;
    const result = await customerService.update(req.params.id, req.body, userId);
    sendSuccess(res, result, "Customer updated successfully");
  },

  async toggleStatus(req: Request<IdParams, unknown, { status: any }>, res: Response) {
    const userId = req.user?.id;
    const result = await customerService.toggleStatus(req.params.id, req.body.status, userId);
    sendSuccess(res, result, "Customer status updated successfully");
  },

  async createApiCredential(req: Request<IdParams>, res: Response) {
    const userId = req.user?.id;
    const result = await customerService.createApiCredential(req.params.id, req.body, userId);
    sendSuccess(
      res,
      result,
      "API credential generated successfully. Save the API secret now; it will not be shown again."
    );
  },

  async listApiCredentials(req: Request<IdParams>, res: Response) {
    const result = await customerService.listApiCredentials(req.params.id);
    sendSuccess(res, result);
  },

  async revokeApiCredential(req: Request<IdParams>, res: Response) {
    const userId = req.user?.id;
    const result = await customerService.revokeApiCredential(
      req.params.id,
      req.params.credentialId!,
      userId
    );
    sendSuccess(res, result, "API credential revoked successfully");
  },

  async rotateApiCredential(req: Request<IdParams>, res: Response) {
    const userId = req.user?.id;
    const result = await customerService.rotateApiCredential(
      req.params.id,
      req.params.credentialId!,
      userId
    );
    sendSuccess(res, result, "API credential rotated successfully. Save the new secret.");
  },

  async adjustWallet(req: Request<IdParams>, res: Response) {
    const userId = req.user?.id;
    const result = await customerService.adjustWallet(req.params.id, req.body, userId);
    sendSuccess(res, result, "Wallet balance adjusted successfully");
  },

  async getTraffic(req: Request<IdParams>, res: Response) {
    const limit = req.query.limit ? parseInt(String(req.query.limit), 10) : 50;
    const result = await customerService.getTraffic(req.params.id, limit);
    sendSuccess(res, result);
  },

  async getWallet(req: Request<IdParams>, res: Response) {
    const limit = req.query.limit ? parseInt(String(req.query.limit), 10) : 20;
    const result = await customerService.getWallet(req.params.id, limit);
    sendSuccess(res, result);
  },

  async getLogs(req: Request<IdParams>, res: Response) {
    const limit = req.query.limit ? parseInt(String(req.query.limit), 10) : 50;
    const result = await customerService.getLogs(req.params.id, limit);
    sendSuccess(res, result);
  },

  async updateApiConfig(req: Request<IdParams>, res: Response) {
    const userId = req.user?.id;
    const result = await customerService.updateApiConfiguration(req.params.id, req.body, userId);
    sendSuccess(res, result, "API configuration updated successfully");
  },

  async setRate(req: Request<IdParams>, res: Response) {
    const userId = req.user?.id;
    const result = await customerService.setRate(req.params.id, req.body, userId);
    sendSuccess(res, result, "Rate assigned successfully");
  },

  async listAllApiCredentials(req: Request, res: Response) {
    const result = await customerService.listAllApiCredentials(req.query as any);
    sendSuccess(res, result, "All customer API credentials retrieved successfully");
  },

  async listGatewaySessions(req: Request, res: Response) {
    const result = await customerService.listGatewaySessions(req.query as any);
    res.json({
      success: true,
      message: "Gateway ingress sessions retrieved successfully",
      data: result.items,
      pagination: result.pagination,
    });
  },

  async listAllRates(req: Request, res: Response) {
    const result = await customerService.listAllRates(req.query as any);
    res.json({
      success: true,
      message: "All customer selling rates retrieved successfully",
      data: result.items,
      pagination: result.pagination,
    });
  },

  async listAllWallets(req: Request, res: Response) {
    const result = await customerService.listAllWallets(req.query as any);
    sendSuccess(res, result, "All customer wallets retrieved successfully");
  },

  async listAllTransactions(req: Request, res: Response) {
    const result = await customerService.listAllTransactions(req.query as any);
    sendSuccess(res, result, "All customer transactions retrieved successfully");
  },

  async getRevenueAnalytics(_req: Request, res: Response) {
    const result = await customerService.getRevenueAnalytics();
    sendSuccess(res, result, "Revenue analytics retrieved successfully");
  },

  async listAllMessages(req: Request, res: Response) {
    const result = await customerService.listAllMessages(req.query as any);
    sendSuccess(res, result, "Gateway messages retrieved successfully");
  },

  async listDlrCallbacks(req: Request, res: Response) {
    const result = await customerService.listDlrCallbacks(req.query as any);
    sendSuccess(res, result, "Customer DLR return channels retrieved successfully");
  },
};
