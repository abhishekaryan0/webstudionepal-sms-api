import { Router } from "express";
import healthRoutes from "../modules/health/health.routes.js";
import userRoutes from "../modules/user/user.routes.js";
import authRoutes from "../modules/auth/auth.routes.js";
import supplierRoutes from "../modules/supplier/supplier.routes.js";
import customerRoutes from "../modules/customer/customer.routes.js";
import smsRoutes from "../modules/sms/sms.routes.js";
import accountRoutes from "../modules/customer-account/account.routes.js";
import docsRoutes from "../modules/docs/docs.routes.js";
import smppRoutes from "../modules/smpp/smpp.routes.js";
import ipWhitelistRoutes from "../modules/ip-whitelist/ip-whitelist.routes.js";
import invoiceRoutes from "../modules/invoice/invoice.routes.js";
import networkOverviewRoutes from "../modules/network-overview/network-overview.routes.js";
import dashboardRoutes from "../modules/dashboard/dashboard.routes.js";
import monitoringRoutes from "../modules/monitoring/monitoring.routes.js";
import {
  routingRouter,
  routeGroupRouter,
  failoverRouter,
  destinationRouter,
  trafficRouter,
  switchingRouter,
} from "../modules/switching/switching.routes.js";
import {
  senderIdRouter,
  senderIdGroupRouter,
  senderIdPolicyRouter,
} from "../modules/sender-id/sender-id.routes.js";
import { adminRetryRouter, messageRetryRouter } from "../modules/dlr-retry/dlr-retry.routes.js";
import referenceRoutes from "../modules/reference/reference.routes.js";

const router = Router();

router.use("/health", healthRoutes);
router.use("/auth", authRoutes);
router.use("/users", userRoutes);
router.use("/suppliers", supplierRoutes);
router.use("/customers", customerRoutes);
router.use("/sms", smsRoutes);
router.use("/account", accountRoutes);
router.use("/docs", docsRoutes);
router.use("/smpp-accounts", smppRoutes);
router.use("/ip-whitelist", ipWhitelistRoutes);
router.use("/invoices", invoiceRoutes);
router.use("/network-overview", networkOverviewRoutes);
router.use("/dashboard", dashboardRoutes);
router.use("/monitoring", monitoringRoutes);
router.use("/routing", routingRouter);
router.use("/route-groups", routeGroupRouter);
router.use("/failover", failoverRouter);
router.use("/destination", destinationRouter);
router.use("/traffic", trafficRouter);
router.use("/switching", switchingRouter);
router.use("/sender-ids", senderIdRouter);
router.use("/sender-id-groups", senderIdGroupRouter);
router.use("/sender-id-policies", senderIdPolicyRouter);
router.use("/admin", adminRetryRouter);
router.use("/messages", messageRetryRouter);
router.use("/reference", referenceRoutes);

export default router;
