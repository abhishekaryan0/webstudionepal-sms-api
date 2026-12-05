import "dotenv/config";

async function test() {
  const loginRes = await fetch("http://localhost:5000/api/v1/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: "admin@webstudiosms.com", password: "WebstudioAdmin@2026" }),
  });
  const cookies = loginRes.headers.get("set-cookie") || "";
  console.log("Login HTTP Status:", loginRes.status);

  // 1. List suppliers
  const listRes = await fetch("http://localhost:5000/api/v1/suppliers", {
    headers: { Cookie: cookies },
  });
  const listData = await listRes.json();
  console.log("Suppliers List Count:", listData.data?.items?.length);
  listData.data?.items?.forEach((s: any) => {
    console.log(`- ${s.name} (${s.code}): ${s.status}, Protocol: ${s.protocol}, Balance: ${s.balance} ${s.defaultCurrency}`);
  });

  const bulksms = listData.data?.items?.find((s: any) => s.code === "SUP-BULKSMS-BD");
  if (!bulksms) {
    console.error("BulkSMSBD not found in list!");
    return;
  }

  // 2. Test Connection
  console.log("\nTesting connection for BulkSMSBD...");
  const testRes = await fetch(`http://localhost:5000/api/v1/suppliers/${bulksms.id}/test-connection`, {
    method: "POST",
    headers: { Cookie: cookies },
  });
  const testData = await testRes.json();
  console.log("Test Connection Result:", JSON.stringify(testData, null, 2));

  // 3. Balance sync
  console.log("\nChecking live balance for BulkSMSBD...");
  const balRes = await fetch(`http://localhost:5000/api/v1/suppliers/${bulksms.id}/balance`, {
    headers: { Cookie: cookies },
  });
  const balData = await balRes.json();
  console.log("Live Balance Result:", JSON.stringify(balData, null, 2));
}

test().catch(console.error);
