import { Router } from "express";
import { authenticate, requireRole } from "../../middlewares/auth.js";
import { validate } from "../../middlewares/validate.js";
import { dlrRetryController } from "./dlr-retry.controller.js";
import {
  enrollmentUpdateSchema,
  bulkEnrollmentSchema,
  policyConfigSchema,
  assignCountryPolicySchema,
  supplierDlrWebhookSchema,
} from "./dlr-retry.schema.js";

const adminRetryRouter = Router();
adminRetryRouter.use(authenticate, requireRole("SUPER_ADMIN", "ADMIN"));

// Customer Retry Management & Enrollment
adminRetryRouter.get("/customer-retry", dlrRetryController.listCustomerRetryManagement);
adminRetryRouter.get("/customer-retry/:customerId", dlrRetryController.getCustomerRetryDetail);
adminRetryRouter.put(
  "/customer-retry/:customerId/enrollment",
  validate({ body: enrollmentUpdateSchema }),
  dlrRetryController.updateEnrollment
);
adminRetryRouter.post(
  "/customer-retry/bulk-enable",
  validate({ body: bulkEnrollmentSchema }),
  dlrRetryController.bulkEnable
);
adminRetryRouter.post(
  "/customer-retry/bulk-disable",
  validate({ body: bulkEnrollmentSchema }),
  dlrRetryController.bulkDisable
);

// Policies (Global, Customer, Country, Operator)
adminRetryRouter.get("/dlr-policies/global", dlrRetryController.getGlobalPolicy);
adminRetryRouter.put(
  "/dlr-policies/global",
  validate({ body: policyConfigSchema }),
  dlrRetryController.updateGlobalPolicy
);
adminRetryRouter.put(
  "/customer-retry/:customerId/policy",
  validate({ body: policyConfigSchema }),
  dlrRetryController.upsertCustomerPolicy
);
adminRetryRouter.post("/customer-retry/:customerId/policy/reset", dlrRetryController.resetCustomerPolicy);

adminRetryRouter.get("/customer-retry/:customerId/countries", dlrRetryController.listCustomerCountries);
adminRetryRouter.post(
  "/customer-retry/:customerId/countries",
  validate({ body: policyConfigSchema.extend({ mobileCountryId: policyConfigSchema.shape.policyName.optional() }).passthrough() }),
  dlrRetryController.upsertCustomerCountryPolicy
);
adminRetryRouter.put(
  "/customer-retry/:customerId/countries/:countryId",
  validate({ body: policyConfigSchema }),
  dlrRetryController.upsertCustomerCountryPolicy
);
adminRetryRouter.delete(
  "/customer-retry/:customerId/countries/:countryId",
  dlrRetryController.deleteCustomerCountryPolicy
);

adminRetryRouter.put(
  "/customer-retry/:customerId/operators/:mobileNetworkId",
  validate({ body: policyConfigSchema }),
  dlrRetryController.upsertCustomerOperatorPolicy
);
adminRetryRouter.delete(
  "/customer-retry/:customerId/operators/:mobileNetworkId",
  dlrRetryController.deleteCustomerOperatorPolicy
);

// Country DLR Management
adminRetryRouter.get("/country-dlr-policies", dlrRetryController.listCountryPolicies);
adminRetryRouter.put(
  "/country-dlr-policies/:countryId",
  validate({ body: policyConfigSchema }),
  dlrRetryController.upsertCountryPolicy
);
adminRetryRouter.post(
  "/country-dlr-policies/:countryId/assign",
  validate({ body: assignCountryPolicySchema }),
  dlrRetryController.assignCountryPolicyToCustomers
);

// Metrics & Retry Monitoring
adminRetryRouter.get("/dlr-metrics/customers", dlrRetryController.getCustomerMetrics);
adminRetryRouter.get("/dlr-metrics/countries", dlrRetryController.getCountryMetrics);
adminRetryRouter.get("/dlr-metrics/suppliers", dlrRetryController.getSupplierMetrics);
adminRetryRouter.get("/retry-jobs", dlrRetryController.listRetryJobs);

// Message Retry Timeline & Supplier DLR Webhook
const messageRetryRouter = Router();
messageRetryRouter.get(
  "/:id/timeline",
  authenticate,
  requireRole("SUPER_ADMIN", "ADMIN"),
  dlrRetryController.getMessageTimeline
);
messageRetryRouter.get(
  "/:id/attempts",
  authenticate,
  requireRole("SUPER_ADMIN", "ADMIN"),
  dlrRetryController.getMessageTimeline
);
messageRetryRouter.get(
  "/:id/dlr",
  authenticate,
  requireRole("SUPER_ADMIN", "ADMIN"),
  dlrRetryController.getMessageTimeline
);
messageRetryRouter.post(
  "/supplier-dlr-webhook",
  validate({ body: supplierDlrWebhookSchema }),
  dlrRetryController.ingestSupplierDlrWebhook
);

export { adminRetryRouter, messageRetryRouter };
