import "dotenv/config";
import { prisma } from "../src/lib/prisma.js";
import { encryptCredential } from "../src/utils/crypto.js";
import { supplierService } from "../src/modules/supplier/supplier.service.js";

const NEST_SMS_KEY = process.env.NEST_SMS_API_KEY || "";
const QUICKCONNECT_API_TOKEN = process.env.QUICKCONNECT_API_TOKEN || "";
const QUICKCONNECT_MOBILE = process.env.QUICKCONNECT_MOBILE || "";
const QUICKCONNECT_PASSWORD = process.env.QUICKCONNECT_PASSWORD || "";

const MINDTREE_SMPP_HOST = process.env.MINDTREE_SMPP_HOST || "";
const MINDTREE_SMPP_PORT = parseInt(process.env.MINDTREE_SMPP_PORT || "20002", 10);
const MINDTREE_SMPP_USER = process.env.MINDTREE_SMPP_USER || "";
const MINDTREE_SMPP_PASS = process.env.MINDTREE_SMPP_PASS || "";

async function upsertNestSms() {
  if (!NEST_SMS_KEY) {
    console.warn("Skipping Nest SMS: NEST_SMS_API_KEY env var is not set.");
    return;
  }
  const code = "SUP-NESTSMS";
  const encKey = encryptCredential(NEST_SMS_KEY);

  const existing = await prisma.supplier.findUnique({ where: { code } });
  const supplier = existing
    ? await prisma.supplier.update({
        where: { id: existing.id },
        data: {
          name: "Nest SMS",
          companyName: "Nest SMS Nepal",
          country: "Nepal",
          supportedDestinations: ["+977"],
          protocol: "HTTP",
          apiBaseUrl: "https://auth.nestsms.com",
          authMethod: "API_KEY",
          status: "ACTIVE",
          defaultCurrency: "NPR",
          tpsLimit: 20,
          timeoutMs: 8000,
          dlrSupported: true,
          balanceMonitoring: true,
          metadata: { adapterType: "nestsms", keyType: "test" },
        },
      })
    : await prisma.supplier.create({
        data: {
          code,
          name: "Nest SMS",
          companyName: "Nest SMS Nepal",
          country: "Nepal",
          supportedDestinations: ["+977"],
          protocol: "HTTP",
          apiBaseUrl: "https://auth.nestsms.com",
          authMethod: "API_KEY",
          status: "ACTIVE",
          connectionStatus: "DISCONNECTED",
          defaultCurrency: "NPR",
          tpsLimit: 20,
          timeoutMs: 8000,
          retryCount: 3,
          dlrSupported: true,
          balanceMonitoring: true,
          metadata: { adapterType: "nestsms", keyType: "test" },
          balance: { create: { balance: 0, currency: "NPR", lowBalanceThreshold: 100 } },
          connections: {
            create: {
              name: "Nest SMS Primary HTTP",
              protocol: "HTTP",
              host: "auth.nestsms.com",
              port: 443,
              endpointPath: "/api/v1/sms/send",
              status: "DISCONNECTED",
            },
          },
          endpoints: {
            create: [
              {
                endpointType: "SEND_SMS",
                name: "Send SMS",
                httpMethod: "POST",
                path: "/api/v1/sms/send",
                fullUrl: "https://auth.nestsms.com/api/v1/sms/send",
                timeoutMs: 8000,
              },
              {
                endpointType: "GET_BALANCE",
                name: "Check Balance",
                httpMethod: "GET",
                path: "/api/v1/sms/balance",
                fullUrl: "https://auth.nestsms.com/api/v1/sms/balance",
                timeoutMs: 8000,
              },
              {
                endpointType: "GET_REPORT",
                name: "Batch/Message Status",
                httpMethod: "GET",
                path: "/api/v1/sms/status/:id",
                fullUrl: "https://auth.nestsms.com/api/v1/sms/status/:id",
                timeoutMs: 8000,
              },
              {
                endpointType: "PING_HEALTH",
                name: "Key Test",
                httpMethod: "GET",
                path: "/api/v1/sms/test",
                fullUrl: "https://auth.nestsms.com/api/v1/sms/test",
                timeoutMs: 8000,
              },
            ],
          },
          dlrConfiguration: {
            create: { mode: "POLL", pollIntervalSeconds: 30 },
          },
          routes: {
            create: {
              routeName: "Nepal Ncell/NTC Default",
              routeCode: "RT-SUP-NESTSMS",
              prefix: "977",
              priority: 1,
              weight: 100,
              costPerSms: 0.45,
              status: "Active",
            },
          },
        },
      });

  await prisma.supplierCredentials.deleteMany({ where: { supplierId: supplier.id } });
  await prisma.supplierCredentials.create({
    data: {
      supplierId: supplier.id,
      authMethod: "API_KEY",
      headerName: "X-API-Key",
      encryptedApiKey: encKey.encrypted,
      iv: encKey.iv,
      authTag: encKey.authTag,
      isActive: true,
    },
  });

  const testResult = await supplierService.testConnection(supplier.id);
  const balanceResult = await supplierService.getBalance(supplier.id);
  console.log("Nest SMS:", { testResult, balanceResult });
}

async function upsertQuickConnect() {
  if (!QUICKCONNECT_API_TOKEN) {
    console.warn("Skipping QuickConnect: QUICKCONNECT_API_TOKEN env var is not set.");
    return;
  }
  const code = "SUP-QUICKCONNECT";
  const encKey = encryptCredential(QUICKCONNECT_API_TOKEN);

  const existing = await prisma.supplier.findUnique({ where: { code } });
  const supplier = existing
    ? await prisma.supplier.update({
        where: { id: existing.id },
        data: {
          name: "QuickConnect",
          companyName: "QuickConnect Biz",
          country: "Nepal",
          supportedDestinations: ["+977"],
          protocol: "HTTP",
          apiBaseUrl: "https://api.quickconnect.biz",
          authMethod: "CUSTOM",
          status: "ACTIVE",
          defaultCurrency: "NPR",
          tpsLimit: 50,
          timeoutMs: 8000,
          dlrSupported: true,
          balanceMonitoring: false,
          metadata: {
            adapterType: "quickconnect",
            authUrl: "https://app.quickconnect.biz/api/api/v1/login",
            refreshUrl: "https://app.quickconnect.biz/api/api/v1/refresh-token",
          },
        },
      })
    : await prisma.supplier.create({
        data: {
          code,
          name: "QuickConnect",
          companyName: "QuickConnect Biz",
          country: "Nepal",
          supportedDestinations: ["+977"],
          protocol: "HTTP",
          apiBaseUrl: "https://api.quickconnect.biz",
          authMethod: "CUSTOM",
          status: "ACTIVE",
          connectionStatus: "DISCONNECTED",
          defaultCurrency: "NPR",
          tpsLimit: 50,
          timeoutMs: 8000,
          retryCount: 3,
          dlrSupported: true,
          balanceMonitoring: false,
          metadata: {
            adapterType: "quickconnect",
            authUrl: "https://app.quickconnect.biz/api/api/v1/login",
            refreshUrl: "https://app.quickconnect.biz/api/api/v1/refresh-token",
          },
          balance: { create: { balance: 0, currency: "NPR", lowBalanceThreshold: 100 } },
          connections: {
            create: {
              name: "QuickConnect Primary HTTP",
              protocol: "HTTP",
              host: "api.quickconnect.biz",
              port: 443,
              endpointPath: "/v3/messaging",
              status: "DISCONNECTED",
            },
          },
          endpoints: {
            create: [
              {
                endpointType: "SEND_SMS",
                name: "Send Messaging v3",
                httpMethod: "POST",
                path: "/v3/messaging",
                fullUrl: "https://api.quickconnect.biz/v3/messaging",
                timeoutMs: 8000,
              },
            ],
          },
          dlrConfiguration: {
            create: { mode: "NONE" },
          },
          routes: {
            create: {
              routeName: "QuickConnect Nepal Default",
              routeCode: "RT-SUP-QUICKCONNECT",
              prefix: "977",
              priority: 2,
              weight: 100,
              costPerSms: 0.5,
              status: "Active",
            },
          },
        },
      });

  await prisma.supplierCredentials.deleteMany({ where: { supplierId: supplier.id } });
  await prisma.supplierCredentials.create({
    data: {
      supplierId: supplier.id,
      authMethod: "CUSTOM",
      headerName: "Api-Token",
      username: QUICKCONNECT_MOBILE || null,
      encryptedApiKey: encKey.encrypted,
      iv: encKey.iv,
      authTag: encKey.authTag,
      isActive: true,
    },
  });

  if (QUICKCONNECT_PASSWORD) {
    const encPass = encryptCredential(QUICKCONNECT_PASSWORD);
    await prisma.supplierCredentials.create({
      data: {
        supplierId: supplier.id,
        authMethod: "BEARER",
        username: QUICKCONNECT_MOBILE || null,
        encryptedPassword: encPass.encrypted,
        iv: encPass.iv,
        authTag: encPass.authTag,
        isActive: true,
      },
    });
  }

  const testResult = await supplierService.testConnection(supplier.id);
  console.log("QuickConnect:", { testResult });
}

async function upsertMindtree234() {
  if (!MINDTREE_SMPP_HOST || !MINDTREE_SMPP_USER || !MINDTREE_SMPP_PASS) {
    console.warn("Skipping mindtree234 SMPP: MINDTREE_SMPP_HOST/USER/PASS env vars are not set.");
    return;
  }

  const code = "SUP-MINDTREE234";
  const encPass = encryptCredential(MINDTREE_SMPP_PASS);
  const apiBaseUrl = `smpp://${MINDTREE_SMPP_HOST}:${MINDTREE_SMPP_PORT}`;

  const existing = await prisma.supplier.findUnique({ where: { code } });
  const supplier = existing
    ? await prisma.supplier.update({
        where: { id: existing.id },
        data: {
          name: "mindtree234",
          companyName: "mindtree234 SMPP",
          country: "Nepal",
          supportedDestinations: ["+977"],
          protocol: "SMPP",
          apiBaseUrl,
          authMethod: "SMPP_CREDENTIALS",
          status: "ACTIVE",
          defaultCurrency: "NPR",
          tpsLimit: 100,
          timeoutMs: 8000,
          dlrSupported: true,
          balanceMonitoring: false,
          metadata: { adapterType: "smpp", protocol: "SMPP", host: MINDTREE_SMPP_HOST, port: MINDTREE_SMPP_PORT },
        },
      })
    : await prisma.supplier.create({
        data: {
          code,
          name: "mindtree234",
          companyName: "mindtree234 SMPP",
          country: "Nepal",
          supportedDestinations: ["+977"],
          protocol: "SMPP",
          apiBaseUrl,
          authMethod: "SMPP_CREDENTIALS",
          status: "ACTIVE",
          connectionStatus: "DISCONNECTED",
          defaultCurrency: "NPR",
          tpsLimit: 100,
          timeoutMs: 8000,
          retryCount: 3,
          dlrSupported: true,
          balanceMonitoring: false,
          metadata: { adapterType: "smpp", protocol: "SMPP", host: MINDTREE_SMPP_HOST, port: MINDTREE_SMPP_PORT },
          balance: { create: { balance: 0, currency: "NPR", lowBalanceThreshold: 100 } },
          connections: {
            create: {
              name: "mindtree234 SMPP Transceiver",
              protocol: "SMPP",
              host: MINDTREE_SMPP_HOST,
              port: MINDTREE_SMPP_PORT,
              bindType: "TRANSCEIVER",
              status: "DISCONNECTED",
            },
          },
          dlrConfiguration: {
            create: { mode: "SMPP_DELIVER_SM" },
          },
          routes: {
            create: {
              routeName: "mindtree234 Nepal SMPP",
              routeCode: "RT-SUP-MINDTREE234",
              prefix: "977",
              priority: 1,
              weight: 100,
              costPerSms: 0.45,
              status: "Active",
            },
          },
        },
      });

  await prisma.supplierCredentials.deleteMany({ where: { supplierId: supplier.id } });
  await prisma.supplierCredentials.create({
    data: {
      supplierId: supplier.id,
      authMethod: "SMPP_CREDENTIALS",
      username: MINDTREE_SMPP_USER,
      encryptedPassword: encPass.encrypted,
      iv: encPass.iv,
      authTag: encPass.authTag,
      isActive: true,
    },
  });

  const testResult = await supplierService.testConnection(supplier.id);
  console.log("mindtree234 SMPP:", { testResult });
}

async function main() {
  await upsertNestSms();
  await upsertQuickConnect();
  await upsertMindtree234();
  await prisma.$disconnect();
}

main().catch(async (err) => {
  console.error("Failed to seed Nepal suppliers:", err);
  await prisma.$disconnect().catch(() => {});
  process.exit(1);
});
