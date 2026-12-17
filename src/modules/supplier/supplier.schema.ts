import { z } from "zod";

export const supplierIdParamSchema = z.object({
  id: z.string().min(1, "Supplier ID is required"),
});

export const createSupplierSchema = z.object({
  code: z.string().trim().min(2).max(50).optional(),
  name: z.string().trim().min(2, "Supplier name must be at least 2 characters").max(100),
  companyName: z.string().trim().max(150).optional(),
  country: z.string().trim().min(2).max(100).default("International"),
  supportedDestinations: z.array(z.string()).default([]),
  protocol: z.enum(["HTTP", "SMPP"]).default("HTTP"),
  apiBaseUrl: z.string().trim().url("Invalid base URL").or(z.string().trim().min(3)).optional(),
  endpoint: z.string().trim().optional(), // Ingress or primary send endpoint
  authType: z.enum(["API_KEY", "BEARER", "BASIC", "SMPP_CREDENTIALS", "QUERY_PARAM", "CUSTOM"]).default("API_KEY"),
  username: z.string().trim().max(100).optional(),
  password: z.string().max(255).optional(),
  apiKey: z.string().max(255).optional(),
  defaultSenderId: z.string().trim().max(20).default("WEBSTUDIOSMS").optional(),
  costPerSms: z.coerce.number().min(0).default(0.01),
  currency: z.string().trim().min(3).max(5).default("USD"),
  balance: z.coerce.number().min(0).default(0),
  tpsLimit: z.coerce.number().int().min(1).max(5000).default(100),
  dailyMessageLimitMin: z.coerce.number().int().min(0).nullable().optional(),
  dailyMessageLimit: z.coerce.number().int().min(0).nullable().optional(),
  timeoutMs: z.coerce.number().int().min(500).max(60000).default(3500),
  retryCount: z.coerce.number().int().min(0).max(10).default(3),
  dlrSupported: z.boolean().default(true),
  dlrCallbackUrl: z.string().trim().optional(),
  balanceMonitoring: z.boolean().default(true),
  status: z.enum(["ACTIVE", "INACTIVE", "SUSPENDED", "MAINTENANCE"]).default("ACTIVE"),
  notes: z.string().max(1000).optional(),
  metadata: z.record(z.string(), z.any()).optional(),
});

export const updateSupplierSchema = createSupplierSchema.partial().refine(
  (data) => Object.keys(data).length > 0,
  { message: "At least one field is required to update" }
);

export const toggleSupplierStatusSchema = z.object({
  status: z.enum(["ACTIVE", "INACTIVE", "SUSPENDED", "MAINTENANCE"]),
});

export const listSuppliersQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  search: z.string().trim().optional(),
  protocol: z.enum(["ALL", "HTTP", "SMPP"]).default("ALL"),
  status: z.enum(["ALL", "ACTIVE", "INACTIVE", "SUSPENDED", "MAINTENANCE"]).default("ALL"),
  country: z.string().trim().optional(),
  sortBy: z.enum(["name", "createdAt", "balance", "currentTps", "latencyMs"]).default("createdAt"),
  sortOrder: z.enum(["asc", "desc"]).default("desc"),
});

export type CreateSupplierInput = z.infer<typeof createSupplierSchema>;
export type UpdateSupplierInput = z.infer<typeof updateSupplierSchema>;
export type ListSuppliersQuery = z.infer<typeof listSuppliersQuerySchema>;
