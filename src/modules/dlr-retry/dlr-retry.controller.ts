import { Request, Response } from "express";
import { prisma } from "../../lib/prisma.js";
import { ApiError } from "../../utils/api-error.js";
import { sendSuccess } from "../../utils/api-response.js";
import { dlrPolicyService } from "./dlr-policy.service.js";
import { dlrMetricsService } from "./dlr-metrics.service.js";
import { dlrRetryEngine } from "./dlr-retry.engine.js";

export const dlrRetryController = {
  // Enrollment & Customer Retry Management
  async listCustomerRetryManagement(req: Request, res: Response) {
    const result = await dlrPolicyService.listCustomerRetryManagement({
      search: req.query.search as string | undefined,
      status: req.query.status as string | undefined,
    });
    sendSuccess(res, result, "Customer retry management list retrieved");
  },

  async getCustomerRetryDetail(req: Request, res: Response) {
    const result = await dlrPolicyService.getCustomerRetryDetail(String(req.params.customerId));
    sendSuccess(res, result, "Customer retry detail retrieved");
  },

  async updateEnrollment(req: Request, res: Response) {
    const adminUserId = (req as any).user?.id as string | undefined;
    const result = await dlrPolicyService.updateEnrollment(
      String(req.params.customerId),
      req.body,
      adminUserId
    );
    sendSuccess(res, result, "Customer intelligent retry enrollment updated");
  },

  async bulkEnable(req: Request, res: Response) {
    const adminUserId = (req as any).user?.id as string | undefined;
    const result = await dlrPolicyService.bulkUpdateEnrollment(req.body.customerIds, true, adminUserId);
    sendSuccess(res, result, "Intelligent retry enabled for selected customers");
  },

  async bulkDisable(req: Request, res: Response) {
    const adminUserId = (req as any).user?.id as string | undefined;
    const result = await dlrPolicyService.bulkUpdateEnrollment(req.body.customerIds, false, adminUserId);
    sendSuccess(res, result, "Intelligent retry disabled for selected customers");
  },

  // Policies (Global, Customer, Country, Operator)
  async getGlobalPolicy(_req: Request, res: Response) {
    const result = await dlrPolicyService.getOrCreateGlobalPolicy();
    sendSuccess(res, result, "Global DLR policy retrieved");
  },

  async updateGlobalPolicy(req: Request, res: Response) {
    const adminUserId = (req as any).user?.id as string | undefined;
    const result = await dlrPolicyService.updateGlobalPolicy(req.body, adminUserId);
    sendSuccess(res, result, "Global DLR policy updated");
  },

  async upsertCustomerPolicy(req: Request, res: Response) {
    const adminUserId = (req as any).user?.id as string | undefined;
    const result = await dlrPolicyService.upsertCustomerPolicy(
      String(req.params.customerId),
      req.body,
      adminUserId
    );
    sendSuccess(res, result, "Customer DLR policy updated");
  },

  async resetCustomerPolicy(req: Request, res: Response) {
    const adminUserId = (req as any).user?.id as string | undefined;
    const result = await dlrPolicyService.resetCustomerPolicyToDefault(
      String(req.params.customerId),
      adminUserId
    );
    sendSuccess(res, result, "Customer DLR policy reset to default");
  },

  async listCustomerCountries(req: Request, res: Response) {
    const detail = await dlrPolicyService.getCustomerRetryDetail(String(req.params.customerId));
    sendSuccess(res, detail.countryPolicies, "Customer country DLR policies retrieved");
  },

  async upsertCustomerCountryPolicy(req: Request, res: Response) {
    const adminUserId = (req as any).user?.id as string | undefined;
    const countryId = String(req.params.countryId || req.body.mobileCountryId);
    const result = await dlrPolicyService.upsertCustomerCountryPolicy(
      String(req.params.customerId),
      countryId,
      req.body,
      adminUserId
    );
    sendSuccess(res, result, "Customer country DLR policy saved");
  },

  async deleteCustomerCountryPolicy(req: Request, res: Response) {
    const adminUserId = (req as any).user?.id as string | undefined;
    const result = await dlrPolicyService.deleteCustomerCountryPolicy(
      String(req.params.customerId),
      String(req.params.countryId),
      adminUserId
    );
    sendSuccess(res, result, "Customer country DLR policy removed");
  },

  async upsertCustomerOperatorPolicy(req: Request, res: Response) {
    const adminUserId = (req as any).user?.id as string | undefined;
    const result = await dlrPolicyService.upsertCustomerOperatorPolicy(
      String(req.params.customerId),
      String(req.params.mobileNetworkId),
      req.body,
      adminUserId
    );
    sendSuccess(res, result, "Customer operator DLR policy saved");
  },

  async deleteCustomerOperatorPolicy(req: Request, res: Response) {
    const adminUserId = (req as any).user?.id as string | undefined;
    const result = await dlrPolicyService.deleteCustomerOperatorPolicy(
      String(req.params.customerId),
      String(req.params.mobileNetworkId),
      adminUserId
    );
    sendSuccess(res, result, "Customer operator DLR policy removed");
  },

  async listCountryPolicies(_req: Request, res: Response) {
    const result = await dlrPolicyService.listCountryPolicies();
    sendSuccess(res, result, "Country DLR policies retrieved");
  },

  async upsertCountryPolicy(req: Request, res: Response) {
    const adminUserId = (req as any).user?.id as string | undefined;
    const result = await dlrPolicyService.upsertCountryPolicy(
      String(req.params.countryId),
      req.body,
      adminUserId
    );
    sendSuccess(res, result, "Country DLR policy saved");
  },

  async assignCountryPolicyToCustomers(req: Request, res: Response) {
    const adminUserId = (req as any).user?.id as string | undefined;
    const result = await dlrPolicyService.assignCountryPolicyToCustomers(
      String(req.params.countryId),
      req.body.customerIds,
      req.body.override,
      adminUserId
    );
    sendSuccess(res, result, "Country DLR policy assigned to selected customers");
  },

  // Metrics
  async getCustomerMetrics(req: Request, res: Response) {
    const result = await dlrMetricsService.getCustomerMetrics(req.query as any);
    sendSuccess(res, result, "Customer DLR metrics retrieved");
  },

  async getCountryMetrics(req: Request, res: Response) {
    const result = await dlrMetricsService.getCountryMetrics(req.query as any);
    sendSuccess(res, result, "Country DLR metrics retrieved");
  },

  async getSupplierMetrics(req: Request, res: Response) {
    const result = await dlrMetricsService.getSupplierMetrics(req.query as any);
    sendSuccess(res, result, "Supplier DLR metrics retrieved");
  },

  // Monitoring & Message Timeline
  async listRetryJobs(req: Request, res: Response) {
    const status = req.query.status as string | undefined;
    const customerId = req.query.customerId as string | undefined;
    const limit = Math.min(200, Math.max(1, Number(req.query.limit || 50)));
    const where: any = {};
    if (status && status !== "ALL") where.status = status;
    if (customerId && customerId !== "ALL") where.customerId = customerId;

    const jobs = await prisma.dlrRetryJob.findMany({
      where,
      take: limit,
      orderBy: { createdAt: "desc" },
      include: {
        message: {
          select: {
            messageId: true,
            recipient: true,
            status: true,
            logicalStatus: true,
            currentAttempt: true,
            maxAttempts: true,
            countryIso: true,
            customer: { select: { displayName: true, customerCode: true } },
          },
        },
      },
    });
    sendSuccess(res, jobs, "Retry jobs retrieved");
  },

  async getMessageTimeline(req: Request, res: Response) {
    const result = await dlrRetryEngine.getMessageTimeline(String(req.params.id));
    if (!result) throw ApiError.notFound("Message not found");
    sendSuccess(res, result, "Message retry timeline retrieved");
  },

  async ingestSupplierDlrWebhook(req: Request, res: Response) {
    const result = await dlrRetryEngine.ingestSupplierDlr(req.body);
    sendSuccess(res, result, "Supplier DLR event processed");
  },
};
