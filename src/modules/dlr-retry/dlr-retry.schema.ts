import { z } from "zod";

export const enrollmentUpdateSchema = z.object({
  enabled: z.boolean(),
  status: z.enum(["DISABLED", "ENABLED", "SUSPENDED", "PENDING_CONFIGURATION"]).optional(),
  allowGlobalFallback: z.boolean().optional(),
});

export const bulkEnrollmentSchema = z.object({
  customerIds: z.array(z.string().uuid()).min(1, "Select at least one customer"),
});

export const policyConfigSchema = z.object({
  policyName: z.string().trim().min(2).max(120).optional(),
  targetDlrPercentage: z.coerce.number().min(0).max(100).optional(),
  minimumDlrPercentage: z.coerce.number().min(0).max(100).optional(),
  warningThreshold: z.coerce.number().min(0).max(100).optional(),
  criticalThreshold: z.coerce.number().min(0).max(100).optional(),
  measurementWindowHours: z.coerce.number().int().min(1).max(720).optional(),
  minimumSampleSize: z.coerce.number().int().min(1).max(100000).optional(),
  maxAttempts: z.coerce.number().int().min(1).max(10).optional(),
  maxAlternativeSuppliers: z.coerce.number().int().min(0).max(10).optional(),
  retryDelaySeconds: z.coerce.number().int().min(1).max(3600).optional(),
  backoffStrategy: z.enum(["FIXED", "LINEAR", "EXPONENTIAL"]).optional(),
  messageValiditySeconds: z.coerce.number().int().min(60).max(86400).optional(),
  retryEnabled: z.boolean().optional(),
  retryTemporaryFailures: z.boolean().optional(),
  retryPermanentFailures: z.boolean().optional(),
  sameSupplierRetryEnabled: z.boolean().optional(),
  alternativeSupplierRetryEnabled: z.boolean().optional(),
  autoRouteManagement: z.boolean().optional(),
  dlrNotificationMode: z.enum(["FINAL_ONLY", "INTERMEDIATE_AND_FINAL"]).optional(),
  maxSupplierCostPerMessage: z.coerce.number().nonnegative().nullable().optional(),
  active: z.boolean().optional(),
});

export const assignCountryPolicySchema = z.object({
  customerIds: z.array(z.string().uuid()).min(1),
  override: policyConfigSchema.optional(),
});

export const supplierDlrWebhookSchema = z.object({
  supplierId: z.string().optional(),
  supplierMessageId: z.string().optional(),
  messageId: z.string().optional(),
  attemptId: z.string().optional(),
  rawStatus: z.string().min(1),
  rawErrorCode: z.string().nullable().optional(),
  deduplicationKey: z.string().optional(),
  isSubmissionTimeout: z.boolean().optional(),
  rawPayload: z.record(z.string(), z.any()).optional(),
});
