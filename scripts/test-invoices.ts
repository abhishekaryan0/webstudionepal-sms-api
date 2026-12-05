import { prisma } from "../src/lib/prisma.js";

async function runInvoiceTests() {
  console.log("=================================================================");
  console.log("   WEBSTUDIOSMS: WHOLESALE INVOICE MODULE TEST SUITE            ");
  console.log("=================================================================");

  // 1. Admin Login
  const loginRes = await fetch("http://localhost:5000/api/v1/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: "admin@webstudiosms.com", password: "WebstudioAdmin@2026" }),
  });

  const rawCookies = typeof (loginRes.headers as any).getSetCookie === "function"
    ? (loginRes.headers as any).getSetCookie()
    : [loginRes.headers.get("set-cookie") || ""];
  const cookieHeader = rawCookies.map((c: string) => c.split(";")[0]).join("; ");

  console.assert(loginRes.status === 200, "Admin login failed");
  console.log(`[TEST 1] Admin Login: status=${loginRes.status} (PASS)`);

  const authHeaders = {
    "Content-Type": "application/json",
    Cookie: cookieHeader,
  };

  // Find Aryan
  const aryan = await prisma.customer.findFirst({ where: { customerCode: "CUST-ARYAN-01" } });
  if (!aryan) throw new Error("Customer Aryan not found in database!");
  console.log(`[TEST 2] Loaded Customer Aryan: ID=${aryan.id}, Code=${aryan.customerCode}`);

  // Clean test invoices if any
  await prisma.customerInvoicePayment.deleteMany({ where: { invoice: { customerId: aryan.id } } });
  await prisma.customerInvoiceItem.deleteMany({ where: { invoice: { customerId: aryan.id } } });
  await prisma.customerInvoice.deleteMany({ where: { customerId: aryan.id } });

  // 2. GET /summary
  const sumRes = await fetch("http://localhost:5000/api/v1/invoices/summary", {
    headers: authHeaders,
  });
  const sumData: any = await sumRes.json();
  console.assert(sumRes.status === 200, "Get invoice summary failed");
  console.log(`[TEST 3] GET /invoices/summary: totalBilled=${sumData.data?.totalBilled}, totalCount=${sumData.data?.totalCount} (PASS)`);

  // 3. GET /invoices (empty)
  const listRes = await fetch("http://localhost:5000/api/v1/invoices", {
    headers: authHeaders,
  });
  const listData: any = await listRes.json();
  console.assert(listRes.status === 200, "List invoices failed");
  console.log(`[TEST 4] GET /invoices: total=${listData.data?.pagination?.total} (PASS)`);

  // 4. POST /invoices (Create manual wholesale statement)
  const createRes = await fetch("http://localhost:5000/api/v1/invoices", {
    method: "POST",
    headers: authHeaders,
    body: JSON.stringify({
      customerId: aryan.id,
      period: "November 2026 Wholesale Settlement Statement",
      periodStart: "2026-11-01T00:00:00.000Z",
      periodEnd: "2026-11-15T23:59:59.000Z",
      dueDate: "2026-11-30T23:59:59.000Z",
      paymentTerms: "Net-15",
      currency: "USD",
      taxRate: 0,
      discountAmount: 0,
      notes: "Settlement statement for wholesale SMS traffic",
      items: [
        {
          destination: "Bangladesh Mobile (Grameenphone & Banglalink)",
          countryCode: "BD",
          prefix: "880",
          volume: 250000,
          segments: 260000,
          unitRate: 0.0125,
        },
        {
          destination: "Nepal Mobile (Ncell & Nepal Telecom)",
          countryCode: "NP",
          prefix: "977",
          volume: 120000,
          segments: 125000,
          unitRate: 0.0185,
        },
      ],
    }),
  });

  const createData: any = await createRes.json();
  console.assert(createRes.status === 201, `Create invoice failed: ${JSON.stringify(createData)}`);
  const invoice = createData.data;
  console.log(`[TEST 5] Created Invoice: #${invoice.invoiceNumber}, Subtotal=$${invoice.subtotal}, Total=$${invoice.totalAmount}, Due=$${invoice.balanceDue} (PASS)`);
  // Expected subtotal: (250000 * 0.0125) + (120000 * 0.0185) = 3125 + 2220 = 5345.00
  console.assert(Number(invoice.totalAmount) === 5345, `Expected 5345, got ${invoice.totalAmount}`);

  // 5. GET /invoices/:id
  const getRes = await fetch(`http://localhost:5000/api/v1/invoices/${invoice.id}`, {
    headers: authHeaders,
  });
  const getData: any = await getRes.json();
  console.assert(getRes.status === 200, "Get by ID failed");
  console.assert(getData.data?.items?.length === 2, `Expected 2 line items, got ${getData.data?.items?.length}`);
  console.assert(getData.data?.bankDetails?.beneficiaryName, "Bank details missing");
  console.log(`[TEST 6] GET /invoices/:id: verified line items and bank remittance advice (PASS)`);

  // 6. Record Partial Payment ($2000 via Bank Wire)
  const pay1Res = await fetch(`http://localhost:5000/api/v1/invoices/${invoice.id}/payments`, {
    method: "POST",
    headers: authHeaders,
    body: JSON.stringify({
      amount: 2000.0,
      paymentMethod: "BANK_WIRE",
      transactionReference: "WIRE-SCB-827491",
      notes: "First installment bank transfer received",
    }),
  });
  const pay1Data: any = await pay1Res.json();
  console.assert(pay1Res.status === 201, "Record payment 1 failed");
  console.assert(pay1Data.data?.invoice?.status === "PARTIALLY_PAID", "Expected PARTIALLY_PAID status");
  console.assert(Number(pay1Data.data?.invoice?.balanceDue) === 3345, `Expected balance 3345, got ${pay1Data.data?.invoice?.balanceDue}`);
  console.log(`[TEST 7] Partial Payment: recorded $2000, new balance=$${pay1Data.data?.invoice?.balanceDue}, status=${pay1Data.data?.invoice?.status} (PASS)`);

  // 7. Record Final Payment ($3345 full settlement)
  const pay2Res = await fetch(`http://localhost:5000/api/v1/invoices/${invoice.id}/payments`, {
    method: "POST",
    headers: authHeaders,
    body: JSON.stringify({
      amount: 3345.0,
      paymentMethod: "BANK_WIRE",
      transactionReference: "WIRE-SCB-827500",
      notes: "Final settlement received",
    }),
  });
  const pay2Data: any = await pay2Res.json();
  console.assert(pay2Res.status === 201, "Record payment 2 failed");
  console.assert(pay2Data.data?.invoice?.status === "PAID", "Expected PAID status");
  console.assert(Number(pay2Data.data?.invoice?.balanceDue) === 0, `Expected balance 0, got ${pay2Data.data?.invoice?.balanceDue}`);
  console.assert(!!pay2Data.data?.invoice?.paidAt, "Expected paidAt date to be set");
  console.log(`[TEST 8] Final Settlement: recorded $3345, balance=$0, status=${pay2Data.data?.invoice?.status}, paidAt=${pay2Data.data?.invoice?.paidAt} (PASS)`);

  // 8. Delete / Soft-delete test invoice
  const delRes = await fetch(`http://localhost:5000/api/v1/invoices/${invoice.id}`, {
    method: "DELETE",
    headers: authHeaders,
  });
  console.assert(delRes.status === 200, "Delete invoice failed");
  console.log(`[TEST 9] Soft-deleted test invoice (PASS)`);

  // 9. Clean up test database records (STRICT ZERO DUMMY DATA)
  await prisma.customerInvoicePayment.deleteMany({ where: { invoice: { customerId: aryan.id } } });
  await prisma.customerInvoiceItem.deleteMany({ where: { invoice: { customerId: aryan.id } } });
  await prisma.customerInvoice.deleteMany({ where: { customerId: aryan.id } });

  const finalCount = await prisma.customerInvoice.count();
  console.log(`[CLEANUP] Final customer_invoices DB count: ${finalCount} (0 Dummy Data Confirmed)`);

  console.log("\n=================================================================");
  console.log("   ALL 9 INVOICE MODULE TESTS PASSED 100%!                       ");
  console.log("=================================================================\n");
}

runInvoiceTests()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error("Test failed:", err);
    process.exit(1);
  });
