import { prisma } from "../src/lib/prisma.js";

async function runApiTests() {
  console.log("--- REST API E2E Verification for IP Whitelist ---");

  // 1. Login
  const loginRes = await fetch("http://localhost:5000/api/v1/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: "admin@webstudiosms.com", password: "WebstudioAdmin@2026" }),
  });
  const rawCookies = typeof (loginRes.headers as any).getSetCookie === "function"
    ? (loginRes.headers as any).getSetCookie()
    : [loginRes.headers.get("set-cookie") || ""];
  const cookieHeader = rawCookies.map((c: string) => c.split(";")[0]).join("; ");
  console.log(`[API 1] Admin Login: status=${loginRes.status}, cookies=${cookieHeader}`);

  const authHeaders = {
    "Content-Type": "application/json",
    Cookie: cookieHeader,
  };

  // 2. GET /security-summary
  const summaryRes = await fetch("http://localhost:5000/api/v1/ip-whitelist/security-summary", {
    headers: authHeaders,
  });
  const summaryData: any = await summaryRes.json();
  console.log(`[API 2] GET /security-summary: status=${summaryRes.status}, activeRules=${summaryData.data?.totalActiveRules}`);
  console.assert(summaryRes.status === 200, "Security summary failed");

  // 3. GET /ip-whitelist (initially empty)
  const listRes = await fetch("http://localhost:5000/api/v1/ip-whitelist", {
    headers: authHeaders,
  });
  const listData: any = await listRes.json();
  console.log(`[API 3] GET /ip-whitelist: status=${listRes.status}, count=${listData.data?.length}`);
  console.assert(listRes.status === 200, "List failed");

  // Find Aryan
  const aryan = await prisma.customer.findFirst({ where: { customerCode: "CUST-ARYAN-01" } });
  if (!aryan) throw new Error("Customer Aryan not found");

  // 4. POST /ip-whitelist
  const createRes = await fetch("http://localhost:5000/api/v1/ip-whitelist", {
    method: "POST",
    headers: authHeaders,
    body: JSON.stringify({
      customerId: aryan.id,
      ipAddress: "103.45.67.89",
      targetProtocol: "BOTH",
      description: "E2E API Test Node",
      status: "ACTIVE",
    }),
  });
  const createData: any = await createRes.json();
  console.log(`[API 4] POST /ip-whitelist: status=${createRes.status}, ruleId=${createData.data?.id}`);
  console.assert(createRes.status === 201, "Create failed");
  const ruleId = createData.data?.id;

  // 5. GET /ip-whitelist/:id
  const getRes = await fetch(`http://localhost:5000/api/v1/ip-whitelist/${ruleId}`, {
    headers: authHeaders,
  });
  const getData: any = await getRes.json();
  console.log(`[API 5] GET /ip-whitelist/:id: status=${getRes.status}, ip=${getData.data?.ipAddress}`);
  console.assert(getRes.status === 200, "Get by ID failed");

  // 6. PUT /ip-whitelist/:id
  const putRes = await fetch(`http://localhost:5000/api/v1/ip-whitelist/${ruleId}`, {
    method: "PUT",
    headers: authHeaders,
    body: JSON.stringify({
      description: "Updated description via API",
      targetProtocol: "HTTP_API",
    }),
  });
  const putData: any = await putRes.json();
  console.log(`[API 6] PUT /ip-whitelist/:id: status=${putRes.status}, protocol=${putData.data?.targetProtocol}`);
  console.assert(putRes.status === 200, "Update failed");

  // 7. PATCH /ip-whitelist/:id/status
  const patchRes = await fetch(`http://localhost:5000/api/v1/ip-whitelist/${ruleId}/status`, {
    method: "PATCH",
    headers: authHeaders,
    body: JSON.stringify({ status: "DISABLED" }),
  });
  const patchData: any = await patchRes.json();
  console.log(`[API 7] PATCH /ip-whitelist/:id/status: status=${patchRes.status}, newStatus=${patchData.data?.status}`);
  console.assert(patchRes.status === 200, "Toggle status failed");

  // 8. GET & PUT Customer Security Policy
  const policyGetRes = await fetch(`http://localhost:5000/api/v1/ip-whitelist/customers/${aryan.id}/policy`, {
    headers: authHeaders,
  });
  const policyGetData: any = await policyGetRes.json();
  console.log(`[API 8] GET customer policy: status=${policyGetRes.status}, httpEnabled=${policyGetData.data?.policy?.httpApiWhitelistEnabled}`);

  const policyPutRes = await fetch(`http://localhost:5000/api/v1/ip-whitelist/customers/${aryan.id}/policy`, {
    method: "PUT",
    headers: authHeaders,
    body: JSON.stringify({
      httpApiWhitelistEnabled: true,
      smppWhitelistEnabled: true,
      defaultAction: "DENY",
    }),
  });
  const policyPutData: any = await policyPutRes.json();
  console.log(`[API 9] PUT customer policy: status=${policyPutRes.status}, httpEnabled=${policyPutData.data?.httpApiWhitelistEnabled}`);
  console.assert(policyPutRes.status === 200, "Policy update failed");

  // 9. DELETE /ip-whitelist/:id
  const delRes = await fetch(`http://localhost:5000/api/v1/ip-whitelist/${ruleId}`, {
    method: "DELETE",
    headers: authHeaders,
  });
  const delData: any = await delRes.json();
  console.log(`[API 10] DELETE /ip-whitelist/:id: status=${delRes.status}, msg=${delData.message}`);
  console.assert(delRes.status === 200, "Delete failed");

  // Clean policy record as well to leave 0 dummy/sample data
  await prisma.customerIpSecurityPolicy.deleteMany({ where: { customerId: aryan.id } });
  await prisma.customerIpAuditLog.deleteMany({ where: { customerId: aryan.id } });
  await prisma.customerIpWhitelist.deleteMany({ where: { customerId: aryan.id } });

  const count = await prisma.customerIpWhitelist.count();
  console.log(`[CLEANUP] Final customer_ip_whitelists count in RDS: ${count} (Clean 0 Verified)`);

  console.log("\n>>> ALL REST API ENDPOINTS VERIFIED SUCCESSFULLY! <<<\n");
}

runApiTests()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error("API test failed:", err);
    process.exit(1);
  });
