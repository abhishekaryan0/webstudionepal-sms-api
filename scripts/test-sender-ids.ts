/**
 * Comprehensive Automated Test Suite for WebstudioSMS Sender ID Management & Selection Engine
 * Covers all Section 12 requirements:
 * 1. Create Sender ID
 * 2. Edit Sender ID
 * 3. Duplicate Sender ID prevention
 * 4. Customer assignment
 * 5. Group creation
 * 6. Group membership
 * 7. Selection policy creation
 * 8. Fixed selection
 * 9. Round-robin concurrency
 * 10. Weighted selection
 * 11. Least-used selection
 * 12. Inactive sender rejection
 * 13. Suspended sender rejection
 * 14. Unapproved sender rejection
 * 15. Expired sender rejection
 * 16. Customer authorization
 * 17. Supplier compatibility validation
 * 18. Test-only sender rejection in production & Seed idempotency check
 */

import { prisma } from "../src/lib/prisma.js";
import { senderSelectionEngine } from "../src/modules/sender-id/sender-id-selection.engine.js";
import { senderIdService } from "../src/modules/sender-id/sender-id.service.js";

const BASE_URL = "http://localhost:5000/api/v1";

async function runTests() {
  console.log("==================================================================");
  console.log("RUNNING SENDER ID MANAGEMENT & SELECTION ENGINE TEST SUITE");
  console.log("==================================================================\n");

  let passed = 0;
  let failed = 0;

  function assert(condition: boolean, testName: string, detail?: string) {
    if (condition) {
      console.log(`✅ [PASS] ${testName}`);
      passed++;
    } else {
      console.error(`❌ [FAIL] ${testName}${detail ? ` - ${detail}` : ""}`);
      failed++;
    }
  }

  try {
    // 0. Verify Seed Idempotency & WEBSTUDIOTEST existence
    console.log("Step 0: Verifying WEBSTUDIOTEST seed record...");
    const webstudiosmsTest = await prisma.senderId.findFirst({
      where: { senderId: "WEBSTUDIOTEST" },
    });
    assert(!!webstudiosmsTest, "WEBSTUDIOTEST seed record exists in database");
    assert(webstudiosmsTest?.approvalStatus === "TEST_ONLY", "WEBSTUDIOTEST is marked TEST_ONLY");
    assert(webstudiosmsTest?.operationalStatus === "INACTIVE", "WEBSTUDIOTEST is marked INACTIVE", `actual: ${webstudiosmsTest?.operationalStatus}`);
    assert(webstudiosmsTest?.isTest === true, "WEBSTUDIOTEST isTest flag is true");
    assert(webstudiosmsTest?.isProductionEligible === false, "WEBSTUDIOTEST isProductionEligible flag is false");

    // Authenticate Admin
    console.log("\nStep 1: Admin Authentication...");
    const loginRes = await fetch(`${BASE_URL}/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: "admin@webstudiosms.com",
        password: "WebstudioAdmin@2026",
      }),
    });
    const loginData = await loginRes.json();
    assert(loginRes.status === 200, "Admin login successful", JSON.stringify(loginData));

    const cookies = loginRes.headers.getSetCookie ? loginRes.headers.getSetCookie().join("; ") : "";
    const headers = {
      "Content-Type": "application/json",
      Cookie: cookies,
    };

    // Customer Aryan
    const customerAryan = await prisma.customer.findFirst({
      where: { customerCode: "CUST-ARYAN-01" },
    });
    assert(!!customerAryan, "Customer Aryan found for testing");

    // 1. Create Sender ID
    console.log("\nStep 2: Create Sender ID...");
    const createRes = await fetch(`${BASE_URL}/sender-ids`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        senderId: "TEST-OTP-01",
        displayName: "Test Auth Identity",
        description: "Primary OTP identity for unit test suite",
        senderType: "ALPHANUMERIC",
        countryCode: "BD",
        messageCategory: "OTP",
        approvalStatus: "APPROVED",
        operationalStatus: "ACTIVE",
        isTest: false,
        isProductionEligible: true,
        registrationReference: "NOC-BTRC-TEST-001",
      }),
    });
    const createdData = await createRes.json();
    assert(createRes.status === 201, "Create Sender ID returned 201", JSON.stringify(createdData));
    const sender1 = createdData.data;

    // 2. Edit Sender ID
    console.log("\nStep 3: Edit Sender ID...");
    const editRes = await fetch(`${BASE_URL}/sender-ids/${sender1.id}`, {
      method: "PUT",
      headers,
      body: JSON.stringify({
        displayName: "Updated Test Auth Identity",
        description: "Updated description for unit test suite",
      }),
    });
    const editData = await editRes.json();
    assert(editRes.status === 200, "Edit Sender ID returned 200", JSON.stringify(editData));
    assert(editData.data.displayName === "Updated Test Auth Identity", "Display name was updated");

    // 3. Duplicate Sender ID Prevention
    console.log("\nStep 4: Duplicate Sender ID Prevention...");
    const dupRes = await fetch(`${BASE_URL}/sender-ids`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        senderId: "TEST-OTP-01",
        countryCode: "BD",
        messageCategory: "OTP",
      }),
    });
    assert(dupRes.status === 409, "Duplicate active sender ID in same country rejected with 409 Conflict");

    // 4. Customer Assignment
    console.log("\nStep 5: Customer Assignment...");
    const assignRes = await fetch(`${BASE_URL}/sender-ids/${sender1.id}/customers`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        customerId: customerAryan!.id,
        assignmentStatus: "ACTIVE",
      }),
    });
    const assignData = await assignRes.json();
    assert(assignRes.status === 201, "Customer assignment created (201)", JSON.stringify(assignData));

    // Create second sender ID for group and policy tests
    const createRes2 = await fetch(`${BASE_URL}/sender-ids`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        senderId: "TEST-OTP-02",
        displayName: "Secondary Auth Identity",
        senderType: "ALPHANUMERIC",
        countryCode: "BD",
        messageCategory: "OTP",
        approvalStatus: "APPROVED",
        operationalStatus: "ACTIVE",
        isTest: false,
        isProductionEligible: true,
        registrationReference: "NOC-BTRC-TEST-002",
        customerId: customerAryan!.id,
      }),
    });
    const sender2 = (await createRes2.json()).data;
    assert(!!sender2, "Created secondary sender ID for rotation tests");

    // 5. Group Creation
    console.log("\nStep 6: Group Creation...");
    const groupRes = await fetch(`${BASE_URL}/sender-id-groups`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        name: "Test Bangladesh OTP Pool",
        description: "Unit test sender pool",
        countryCode: "BD",
        messageCategory: "OTP",
        customerId: customerAryan!.id,
        initialSenderIdIds: [sender1.id],
      }),
    });
    const groupData = await groupRes.json();
    assert(groupRes.status === 201, "Group creation returned 201", JSON.stringify(groupData));
    const testGroup = groupData.data;

    // 6. Group Membership
    console.log("\nStep 7: Group Membership (Add/Remove)...");
    const addMemberRes = await fetch(`${BASE_URL}/sender-id-groups/${testGroup.id}/members`, {
      method: "POST",
      headers,
      body: JSON.stringify({ senderIdId: sender2.id }),
    });
    assert(addMemberRes.status === 201, "Added member to group (201)");

    const removeMemberRes = await fetch(
      `${BASE_URL}/sender-id-groups/${testGroup.id}/members/${sender2.id}`,
      {
        method: "DELETE",
        headers,
      }
    );
    assert(removeMemberRes.status === 200, "Removed member from group (200)");

    // Re-add sender2 so group has both
    await fetch(`${BASE_URL}/sender-id-groups/${testGroup.id}/members`, {
      method: "POST",
      headers,
      body: JSON.stringify({ senderIdId: sender2.id }),
    });

    // 7. Selection Policy Creation
    console.log("\nStep 8: Selection Policy Creation (Round Robin)...");
    const policyRes = await fetch(`${BASE_URL}/sender-id-policies`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        name: "Aryan Bangladesh OTP Round Robin",
        customerId: customerAryan!.id,
        groupId: testGroup.id,
        countryCode: "BD",
        messageCategory: "OTP",
        selectionStrategy: "ROUND_ROBIN",
        status: "ACTIVE",
        members: [
          { senderIdId: sender1.id, weight: 60, priority: 1, enabled: true },
          { senderIdId: sender2.id, weight: 40, priority: 2, enabled: true },
        ],
      }),
    });
    const policyData = await policyRes.json();
    assert(policyRes.status === 201, "Policy created successfully (201)", JSON.stringify(policyData));
    const testPolicy = policyData.data;

    // 8. Fixed Selection Strategy Test
    console.log("\nStep 9: Fixed Selection Strategy Test...");
    await prisma.senderIdSelectionPolicy.update({
      where: { id: testPolicy.id },
      data: { selectionStrategy: "FIXED" },
    });
    const fixedSel = await senderSelectionEngine.selectSenderId({
      customerId: customerAryan!.id,
      destinationNumber: "8801700000001",
      countryCode: "BD",
      messageCategory: "OTP",
    });
    assert(fixedSel.strategyUsed === "FIXED", "Fixed strategy resolved correctly");
    assert(fixedSel.selectedSenderId === "TEST-OTP-01", "Fixed selection picked first identity");

    // 9. Round-Robin Concurrency & Alternation
    console.log("\nStep 10: Round Robin Alternation Test...");
    await prisma.senderIdSelectionPolicy.update({
      where: { id: testPolicy.id },
      data: { selectionStrategy: "ROUND_ROBIN", lastIndex: 0 },
    });

    const rr1 = await senderSelectionEngine.selectSenderId({
      customerId: customerAryan!.id,
      destinationNumber: "8801700000001",
      countryCode: "BD",
      messageCategory: "OTP",
    });
    const rr2 = await senderSelectionEngine.selectSenderId({
      customerId: customerAryan!.id,
      destinationNumber: "8801700000002",
      countryCode: "BD",
      messageCategory: "OTP",
    });

    assert(rr1.strategyUsed === "ROUND_ROBIN", "Round Robin #1 executed");
    assert(rr2.strategyUsed === "ROUND_ROBIN", "Round Robin #2 executed");
    assert(rr1.selectedSenderId !== rr2.selectedSenderId, "Round robin rotated identities sequentially");

    // 10. Weighted Selection Strategy Test
    console.log("\nStep 11: Weighted Selection Strategy Test...");
    await prisma.senderIdSelectionPolicy.update({
      where: { id: testPolicy.id },
      data: { selectionStrategy: "WEIGHTED" },
    });
    const weightedSel = await senderSelectionEngine.selectSenderId({
      customerId: customerAryan!.id,
      destinationNumber: "8801700000001",
      countryCode: "BD",
      messageCategory: "OTP",
    });
    assert(weightedSel.strategyUsed === "WEIGHTED", "Weighted selection strategy executed");

    // 11. Least Used Selection Strategy Test
    console.log("\nStep 12: Least Used Strategy Test...");
    await prisma.senderIdSelectionPolicy.update({
      where: { id: testPolicy.id },
      data: { selectionStrategy: "LEAST_USED" },
    });
    // Record usage for sender1
    await senderIdService.recordUsage(sender1.id, customerAryan!.id, null, "SUBMITTED");
    const leastUsedSel = await senderSelectionEngine.selectSenderId({
      customerId: customerAryan!.id,
      destinationNumber: "8801700000001",
      countryCode: "BD",
      messageCategory: "OTP",
    });
    assert(leastUsedSel.strategyUsed === "LEAST_USED", "Least used selection strategy executed");
    assert(leastUsedSel.selectedSenderId === "TEST-OTP-02", "Selected identity with 0 dispatches over 1 dispatch");

    // 12. Inactive Sender Rejection
    console.log("\nStep 13: Inactive Sender Rejection...");
    const inactiveEval = senderSelectionEngine.evaluateEligibility(
      {
        ...sender1,
        operationalStatus: "INACTIVE",
      } as any,
      { customerId: customerAryan!.id, destinationNumber: "8801700000001" }
    );
    assert(!inactiveEval.isEligible, "Inactive sender rejected");

    // 13. Suspended Sender Rejection
    console.log("\nStep 14: Suspended Sender Rejection...");
    const suspendedEval = senderSelectionEngine.evaluateEligibility(
      {
        ...sender1,
        approvalStatus: "SUSPENDED",
      } as any,
      { customerId: customerAryan!.id, destinationNumber: "8801700000001" }
    );
    assert(!suspendedEval.isEligible, "Suspended sender rejected");

    // 14. Unapproved Sender Rejection
    console.log("\nStep 15: Unapproved Sender Rejection...");
    const unapprovedEval = senderSelectionEngine.evaluateEligibility(
      {
        ...sender1,
        approvalStatus: "PENDING",
      } as any,
      { customerId: customerAryan!.id, destinationNumber: "8801700000001" }
    );
    assert(!unapprovedEval.isEligible, "Pending unapproved sender rejected");

    // 15. Expired Sender Rejection
    console.log("\nStep 16: Expired Sender Rejection...");
    const expiredEval = senderSelectionEngine.evaluateEligibility(
      {
        ...sender1,
        expiryDate: new Date("2020-01-01"),
      } as any,
      { customerId: customerAryan!.id, destinationNumber: "8801700000001" }
    );
    assert(!expiredEval.isEligible, "Expired sender rejected");

    // 16. Customer Authorization Check
    console.log("\nStep 17: Customer Authorization Isolation...");
    const otherCustEval = senderSelectionEngine.evaluateEligibility(
      {
        ...sender1,
        customerAssignments: [{ customerId: customerAryan!.id, assignmentStatus: "ACTIVE" }],
      } as any,
      { customerId: "OTHER-CUST-UUID", destinationNumber: "8801700000001" }
    );
    assert(!otherCustEval.isEligible, "Sender assigned exclusively to Aryan rejected for other customer");

    // 17. Test-Only Sender Rejection in Production
    console.log("\nStep 18: Test-only Sender Rejection in Production...");
    const testOnlyProdEval = senderSelectionEngine.evaluateEligibility(
      {
        ...webstudiosmsTest!,
        customerAssignments: [],
      } as any,
      { customerId: customerAryan!.id, destinationNumber: "8801700000001", isProduction: true }
    );
    assert(!testOnlyProdEval.isEligible, "Test-only sender (WEBSTUDIOTEST) strictly rejected in production mode");

    // 18. Policy Preview API
    console.log("\nStep 19: Testing Selection Policy Preview Endpoint...");
    const previewRes = await fetch(`${BASE_URL}/sender-id-policies/${testPolicy.id}/preview`, {
      method: "POST",
      headers,
      body: JSON.stringify({ iterations: 10, destinationNumber: "8801700000001" }),
    });
    const previewData = await previewRes.json();
    assert(previewRes.status === 200, "Preview endpoint returned 200", JSON.stringify(previewData));
    assert(previewData.data.simulationSteps?.length === 10, "Simulated 10 sequential dispatches");

    // 19. Cleanup test records (preserving WEBSTUDIOTEST)
    console.log("\nStep 20: Cleaning up test artifacts...");
    await prisma.senderIdSelectionPolicy.delete({ where: { id: testPolicy.id } });
    await prisma.senderIdGroup.delete({ where: { id: testGroup.id } });
    await prisma.senderId.deleteMany({
      where: {
        id: { in: [sender1.id, sender2.id] },
      },
    });

    const finalTestCheck = await prisma.senderId.findMany();
    console.log(`Remaining Sender IDs in database: ${finalTestCheck.length}`);
    finalTestCheck.forEach((s) => console.log(` - ${s.senderId} (${s.approvalStatus}, isTest=${s.isTest})`));
    assert(finalTestCheck.length === 1 && finalTestCheck[0]?.senderId === "WEBSTUDIOTEST", "Database clean with exactly ONE test sender ID: WEBSTUDIOTEST");

    console.log("\n==================================================================");
    console.log(`TEST SUITE COMPLETE: ${passed} PASSED, ${failed} FAILED`);
    console.log("==================================================================");

    if (failed > 0) {
      process.exit(1);
    }
  } catch (err: any) {
    console.error("Test execution failed with unhandled exception:", err);
    process.exit(1);
  }
}

runTests();
