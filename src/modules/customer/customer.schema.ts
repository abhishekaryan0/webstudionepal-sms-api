import { z } from "zod";

export const createCustomerSchema = z.object({
  displayName: z.string().trim().min(2, "Customer display name is required").max(100),
  companyName: z.string().trim().max(100).optional(),
  customerCode: z
    .string()
    .trim()
    .regex(/^[A-Z0-9_-]{3,25}$/, "Customer code must be 3-25 alphanumeric characters, hyphens or underscores")
    .optional()
    .or(z.literal("")),
  contactPerson: z.string().trim().max(100).optional(),
  email: z.string().trim().email("Invalid email format").optional().or(z.literal("")),
  phone: z.string().trim().max(30).optional().or(z.literal("")),
  country: z.string().trim().max(100).default("International"),
  billingCurrency: z.string().trim().min(3).max(5).default("USD"),
  connectionType: z.enum(["HTTP", "SMPP", "BOTH"]).default("HTTP"),
  accountStatus: z.enum(["ACTIVE", "INACTIVE", "SUSPENDED"]).default("ACTIVE"),
  creditLimit: z.coerce.number().min(0).default(0),
  maximumTPS: z.coerce.number().int().min(1).max(2000).default(50),
  notes: z.string().trim().max(1000).optional(),
  metadata: z.record(z.string(), z.any()).optional(),
  initialBalance: z.coerce.number().min(0).default(0),
});

export const updateCustomerSchema = createCustomerSchema.partial();

export const listCustomersQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  search: z.string().trim().optional(),
  status: z.enum(["ALL", "ACTIVE", "INACTIVE", "SUSPENDED"]).default("ALL"),
  connectionType: z.enum(["ALL", "HTTP", "SMPP", "BOTH"]).default("ALL"),
  country: z.string().trim().optional(),
  sortBy: z.enum(["createdAt", "displayName", "customerCode", "maximumTPS"]).default("createdAt"),
  sortOrder: z.enum(["asc", "desc"]).default("desc"),
});

export const createApiCredentialSchema = z.object({
  name: z.string().trim().min(2).max(100).default("HTTP API Key"),
  environment: z.enum(["live", "test"]).default("live"),
  expiresInDays: z.coerce.number().int().min(1).max(3650).optional(),
});

export const updateApiConfigSchema = z.object({
  apiStatus: z.enum(["ACTIVE", "SUSPENDED", "REVOKED"]).optional(),
  maximumTps: z.coerce.number().int().min(1).max(2000).optional(),
  rateLimitPerMinute: z.coerce.number().int().min(10).max(60000).optional(),
  dailyTrafficLimit: z.coerce.number().int().min(0).optional(),
  ipWhitelistEnabled: z.boolean().optional(),
  webhookUrl: z.string().trim().url().optional().or(z.literal("")),
  webhookSecret: z.string().trim().max(100).optional(),
  allowedPermissions: z.array(z.string()).optional(),
});

export const allowedIpSchema = z.object({
  ipAddress: z.string().trim().min(3).max(50),
  description: z.string().trim().max(100).optional(),
});

export const adjustWalletSchema = z.object({
  type: z.enum(["DEPOSIT", "REFUND", "CREDIT_ADJUSTMENT"]),
  amount: z.coerce.number().positive("Amount must be greater than 0"),
  description: z.string().trim().min(3, "Description is required").max(255),
  referenceId: z.string().trim().max(100).optional(),
});

export const customerRateSchema = z.object({
  country: z.string().trim().min(2).max(100),
  prefix: z.string().trim().min(1).max(10),
  rate: z.coerce.number().positive("Rate must be greater than 0"),
  currency: z.string().trim().min(3).max(5).default("USD"),
});

export type CreateCustomerInput = z.infer<typeof createCustomerSchema>;
export type UpdateCustomerInput = z.infer<typeof updateCustomerSchema>;
export type ListCustomersQuery = z.infer<typeof listCustomersQuerySchema>;
export type CreateApiCredentialInput = z.infer<typeof createApiCredentialSchema>;
export type UpdateApiConfigInput = z.infer<typeof updateApiConfigSchema>;
export type AllowedIpInput = z.infer<typeof allowedIpSchema>;
export type AdjustWalletInput = z.infer<typeof adjustWalletSchema>;
export type CustomerRateInput = z.infer<typeof customerRateSchema>;
