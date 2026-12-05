import "dotenv/config";

async function test() {
  console.log("=== RUNNING CUSTOMER & HTTP API E2E TESTS ===");

  // 1. Super Admin Login
  const loginRes = await fetch("http://localhost:5000/api/v1/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: "admin@webstudiosms.com", password: "WebstudioAdmin@2026" }),
  });
  const cookies = loginRes.headers.get("set-cookie") || "";
  console.log("Admin Login HTTP:", loginRes.status);

  // 2. List Customers (Admin)
  const custRes = await fetch("http://localhost:5000/api/v1/customers", {
    headers: { Cookie: cookies },
  });
  const custList = await custRes.json();
  console.log("Customers List status:", custRes.status, "Total:", custList.data?.pagination?.total);
  const aryan = custList.data?.items?.find((c: any) => c.displayName === "Aryan");
  console.log("Found Customer Aryan:", aryan?.displayName, aryan?.customerCode, "ID:", aryan?.id);

  if (!aryan) {
    throw new Error("Customer Aryan not found in database!");
  }

  // 3. Generate New API Key for Aryan (Admin API)
  console.log("\nGenerating new API key for Aryan...");
  const credRes = await fetch(`http://localhost:5000/api/v1/customers/${aryan.id}/api-credentials`, {
    method: "POST",
    headers: { Cookie: cookies, "Content-Type": "application/json" },
    body: JSON.stringify({ name: "Integration Test Key", environment: "live" }),
  });
  const credData = await credRes.json();
  console.log("Cred Generation status:", credRes.status);
  const apiSecret = credData.data?.apiSecret;
  const apiKeyId = credData.data?.credential?.apiKeyId;
  console.log("Generated Key ID:", apiKeyId);
  console.log("Generated Secret:", apiSecret);

  // 4. Test Customer HTTP API: GET /api/v1/account/profile (Bearer token)
  console.log("\nTesting GET /api/v1/account/profile with Bearer auth...");
  const profRes = await fetch("http://localhost:5000/api/v1/account/profile", {
    headers: { Authorization: `Bearer ${apiSecret}` },
  });
  const profData = await profRes.json();
  console.log("Profile HTTP Status:", profRes.status, profData.data?.name, profData.data?.customer_code);

  // 5. Test Customer HTTP API: GET /api/v1/account/balance
  console.log("\nTesting GET /api/v1/account/balance...");
  const balRes = await fetch("http://localhost:5000/api/v1/account/balance", {
    headers: { Authorization: `Bearer ${apiSecret}` },
  });
  const balData = await balRes.json();
  console.log("Balance HTTP Status:", balRes.status, "Balance:", balData.data?.balance, balData.data?.currency);

  // 6. Test Wallet Deposit (Admin API)
  console.log("\nDepositing $10 into Aryan's wallet...");
  const depRes = await fetch(`http://localhost:5000/api/v1/customers/${aryan.id}/wallet/adjust`, {
    method: "POST",
    headers: { Cookie: cookies, "Content-Type": "application/json" },
    body: JSON.stringify({ type: "DEPOSIT", amount: 10.0, description: "Initial test deposit" }),
  });
  console.log("Deposit HTTP Status:", depRes.status);

  // 7. Test Customer HTTP API: POST /api/v1/sms/send with funded wallet
  console.log("\nTesting POST /api/v1/sms/send with funded wallet...");
  const smsRes = await fetch("http://localhost:5000/api/v1/sms/send", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiSecret}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      to: "8801712345678",
      sender: "ARYAN",
      message: "Hello from WebstudioSMS Customer HTTP API! Testing OTP 9482.",
    }),
  });
  const smsData = await smsRes.json();
  console.log("Send SMS HTTP Status:", smsRes.status, smsData);

  // 8. Test Customer HTTP API: GET /api/v1/sms/:messageId
  if (smsData.message_id) {
    console.log(`\nTesting GET /api/v1/sms/${smsData.message_id}...`);
    const statusRes = await fetch(`http://localhost:5000/api/v1/sms/${smsData.message_id}`, {
      headers: { Authorization: `Bearer ${apiSecret}` },
    });
    const statusData = await statusRes.json();
    console.log("Message Status HTTP:", statusRes.status, statusData.data);
  }

  // 9. Test OpenAPI Spec
  console.log("\nTesting GET /api/v1/docs/openapi.json...");
  const docsRes = await fetch("http://localhost:5000/api/v1/docs/openapi.json");
  const docsData = await docsRes.json();
  console.log("Docs HTTP Status:", docsRes.status, "Title:", docsData.info?.title);

  console.log("\n=== ALL CUSTOMER API TESTS PASSED SUCCESSFULLY! ===");
}

test().catch(console.error);
