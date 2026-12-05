import assert from "node:assert/strict";
import { prisma } from "../src/lib/prisma.js";
import { routingEngineService } from "../src/modules/switching/routing-engine.service.js";
import { validateAndNormalizeConditions } from "../src/modules/switching/routing-validation.js";
import { smppService } from "../src/modules/smpp/smpp.service.js";
import { smsService } from "../src/modules/sms/sms.service.js";

async function runTests() {
  console.log("==================================================================");
  console.log("  WEBSTUDIOSMS: MANUAL MCC/MNC ROUTING UNIT & INTEGRATION TESTS   ");
  console.log("==================================================================");

  const createdRuleIds: string[] = [];
  const createdSupplierIds: string[] = [];
  const createdMessageIds: string[] = [];

  let passed = 0;
  let total = 0;

  async function test(name: string, fn: () => Promise<void> | void) {
    total++;
    try {
      await fn();
      passed++;
      console.log(` [PASS] ${total}. ${name}`);
    } catch (err: any) {
      console.error(` [FAIL] ${total}. ${name}:`, err?.message || err);
      throw err;
    }
  }

  try {
    // ---------------------------------------------------------------
    // SETUP: Temporary Active & Inactive Suppliers + Test Customer
    // ---------------------------------------------------------------
    const ts = Date.now().toString(36).toUpperCase();
    const supA = await prisma.supplier.create({
      data: {
        code: `TEST-SUP-A-${ts}`,
        name: `Test Supplier A (${ts})`,
        country: "Bangladesh",
        protocol: "HTTP",
        status: "ACTIVE",
        connectionStatus: "CONNECTED",
      },
    });
    const supB = await prisma.supplier.create({
      data: {
        code: `TEST-SUP-B-${ts}`,
        name: `Test Supplier B (${ts})`,
        country: "Bangladesh",
        protocol: "HTTP",
        status: "ACTIVE",
        connectionStatus: "CONNECTED",
      },
    });
    const supInactive = await prisma.supplier.create({
      data: {
        code: `TEST-SUP-OFF-${ts}`,
        name: `Test Inactive Supplier (${ts})`,
        country: "Bangladesh",
        protocol: "HTTP",
        status: "INACTIVE",
        connectionStatus: "DISCONNECTED",
      },
    });
    createdSupplierIds.push(supA.id, supB.id, supInactive.id);

    const customer = await prisma.customer.findFirst({ where: { accountStatus: "ACTIVE" } });
    const smppAccount = await prisma.customerSmppAccount.findFirst({ where: { accountStatus: "ACTIVE" } });

    // Use an unused test MCC '998' and '999' so we don't collide with any live production rules
    // ---------------------------------------------------------------
    // UNIT TESTS: Validation & Normalization
    // ---------------------------------------------------------------
    await test("Invalid MCC (letters / wrong length) is rejected", () => {
      assert.throws(
        () =>
          validateAndNormalizeConditions("OPERATOR_BASED", [
            { conditionType: "OPERATOR_MCC_MNC", mcc: "47A", mnc: "01", matchMode: "EXACT_MCC_MNC", priority: 1 },
          ]),
        /Invalid MCC/
      );
      assert.throws(
        () =>
          validateAndNormalizeConditions("OPERATOR_BASED", [
            { conditionType: "OPERATOR_MCC_MNC", mcc: "47", mnc: "01", matchMode: "EXACT_MCC_MNC", priority: 1 },
          ]),
        /Invalid MCC/
      );
    });

    await test("Invalid MNC (wrong length / empty for exact / letters) is rejected", () => {
      assert.throws(
        () =>
          validateAndNormalizeConditions("OPERATOR_BASED", [
            { conditionType: "OPERATOR_MCC_MNC", mcc: "998", mnc: "1", matchMode: "EXACT_MCC_MNC", priority: 1 },
          ]),
        /Invalid MNC/
      );
      assert.throws(
        () =>
          validateAndNormalizeConditions("OPERATOR_BASED", [
            { conditionType: "OPERATOR_MCC_MNC", mcc: "998", mnc: "", matchMode: "EXACT_MCC_MNC", priority: 1 },
          ]),
        /MNC is required/
      );
      assert.throws(
        () =>
          validateAndNormalizeConditions("OPERATOR_BASED", [
            { conditionType: "OPERATOR_MCC_MNC", mcc: "998", mnc: "0A", matchMode: "EXACT_MCC_MNC", priority: 1 },
          ]),
        /Invalid MNC/
      );
    });

    await test("Leading-zero MNC is preserved as string ('01', '002')", () => {
      const normalized = validateAndNormalizeConditions("OPERATOR_BASED", [
        { conditionType: "OPERATOR_MCC_MNC", mcc: "998", mnc: "01", matchMode: "EXACT_MCC_MNC", priority: 1 },
        { conditionType: "OPERATOR_MCC_MNC", mcc: "998", mnc: "002", matchMode: "EXACT_MCC_MNC", priority: 2 },
      ]);
      assert.equal(normalized[0]?.mnc, "01");
      assert.equal(normalized[1]?.mnc, "002");
    });

    await test("Duplicate MCC/MNC condition within same policy is rejected", () => {
      assert.throws(
        () =>
          validateAndNormalizeConditions("OPERATOR_BASED", [
            { conditionType: "OPERATOR_MCC_MNC", mcc: "998", mnc: "01", matchMode: "EXACT_MCC_MNC", priority: 1 },
            { conditionType: "OPERATOR_MCC_MNC", mcc: "998", mnc: "01", matchMode: "EXACT_MCC_MNC", priority: 2 },
          ]),
        /Duplicate MCC\/MNC condition/
      );
    });

    await test("Inactive supplier cannot be assigned to a routing policy", async () => {
      await assert.rejects(
        () =>
          routingEngineService.create({
            ruleCode: `TEST-INACT-SUP-${ts}`,
            name: "Inactive Supplier Policy",
            policyType: "OPERATOR_BASED",
            targetSupplierId: supInactive.id,
            priority: 1,
            conditions: [
              { conditionType: "OPERATOR_MCC_MNC", mcc: "998", mnc: "01", matchMode: "EXACT_MCC_MNC", priority: 1 },
            ],
          }),
        /Only ACTIVE suppliers/
      );
    });

    // ---------------------------------------------------------------
    // POLICY LIFECYCLE: Create, Edit, Condition Delete
    // ---------------------------------------------------------------
    let exactRuleId = "";
    await test("Create, Edit, and safely delete condition on OPERATOR_BASED policy", async () => {
      const created = await routingEngineService.create({
        ruleCode: `TEST-OP-EXACT-${ts}`,
        name: "Test Exact 998/01",
        policyType: "OPERATOR_BASED",
        targetSupplierId: supA.id,
        priority: 1,
        conditions: [
          {
            conditionType: "OPERATOR_MCC_MNC",
            mcc: "998",
            mnc: "01",
            matchMode: "EXACT_MCC_MNC",
            operatorName: "TestTel 01",
            country: "Bangladesh",
            priority: 1,
          },
          {
            conditionType: "OPERATOR_MCC_MNC",
            mcc: "998",
            mnc: "09",
            matchMode: "EXACT_MCC_MNC",
            operatorName: "TestTel 09",
            country: "Bangladesh",
            priority: 2,
          },
        ],
      });
      exactRuleId = created.id;
      createdRuleIds.push(created.id);
      assert.equal(created.conditions.length, 2);
      assert.equal(created.conditions[0]?.mnc, "01");

      // Delete second condition safely
      await routingEngineService.deleteCondition(created.id, created.conditions[1]!.id);
      const fetched = await routingEngineService.getById(created.id);
      assert.equal(fetched.conditions.length, 1);

      // Deleting the last condition must be blocked
      await assert.rejects(
        () => routingEngineService.deleteCondition(created.id, fetched.conditions[0]!.id),
        /Cannot delete the last MCC\/MNC condition/
      );

      // Update policy name
      const updated = await routingEngineService.update(created.id, { name: "Test Exact 998/01 Updated" });
      assert.equal(updated.name, "Test Exact 998/01 Updated");
    });

    // Create MCC-only rule at equal priority (priority 1) -> Sup B
    const mccOnlyRule = await routingEngineService.create({
      ruleCode: `TEST-OP-MCCONLY-${ts}`,
      name: "Test MCC-Only 998",
      policyType: "OPERATOR_BASED",
      targetSupplierId: supB.id,
      priority: 1,
      conditions: [
        {
          conditionType: "OPERATOR_MCC_MNC",
          mcc: "998",
          mnc: null,
          matchMode: "MCC_ONLY",
          country: "Bangladesh",
          priority: 1,
        },
      ],
    });
    createdRuleIds.push(mccOnlyRule.id);

    // ---------------------------------------------------------------
    // ROUTING ENGINE MATCHING TESTS
    // ---------------------------------------------------------------
    await test("Exact MCC/MNC match (998/01) selects Supplier A and wins over MCC-only at equal priority", async () => {
      const sim = await routingEngineService.simulate({
        destinationNumber: "8801700000001",
        mcc: "998",
        mnc: "01",
        isSimulation: true,
      });
      assert.equal(sim.simulationStatus, "SUCCESS");
      assert.equal(sim.selectedRule?.id, exactRuleId);
      assert.equal(sim.selectedSupplier?.supplierId, supA.id);
      assert.equal(sim.matchedCondition?.matchMode, "EXACT_MCC_MNC");
      assert.equal(sim.metadataSource, "SIMULATOR_MANUAL");
    });

    await test("Same MCC (998) with different MNC (02) does NOT match Exact 998/01, falls to MCC-only 998 -> Sup B", async () => {
      const sim = await routingEngineService.simulate({
        destinationNumber: "8801700000001",
        mcc: "998",
        mnc: "02",
        isSimulation: true,
      });
      assert.equal(sim.selectedRule?.id, mccOnlyRule.id);
      assert.equal(sim.selectedSupplier?.supplierId, supB.id);
      assert.equal(sim.matchedCondition?.matchMode, "MCC_ONLY");
    });

    await test("Missing MNC does NOT match Exact rule (998/01), matches MCC-only rule (998/*)", async () => {
      const sim = await routingEngineService.simulate({
        destinationNumber: "8801700000001",
        mcc: "998",
        mnc: null,
        isSimulation: true,
      });
      assert.equal(sim.selectedRule?.id, mccOnlyRule.id);
      assert.equal(sim.matchedCondition?.matchMode, "MCC_ONLY");
    });

    await test("Missing MCC does NOT match any OPERATOR_BASED policy and invokes fallback route", async () => {
      const sim = await routingEngineService.simulate({
        destinationNumber: "8801700000001",
        mcc: null,
        mnc: null,
      });
      assert.notEqual(sim.selectedRule?.policyType, "OPERATOR_BASED");
      assert.equal(sim.fallbackUsed, true);
    });

    await test("Inactive policy cannot be selected", async () => {
      await routingEngineService.toggleStatus(exactRuleId, "DISABLED");
      const sim = await routingEngineService.simulate({
        destinationNumber: "8801700000001",
        mcc: "998",
        mnc: "01",
        isSimulation: true,
      });
      assert.notEqual(sim.selectedRule?.id, exactRuleId);
      assert.equal(sim.selectedRule?.id, mccOnlyRule.id);
      await routingEngineService.toggleStatus(exactRuleId, "ACTIVE");
    });

    await test("Higher-priority eligible policy (priority 1 vs priority 5) wins", async () => {
      const lowPrio = await routingEngineService.create({
        ruleCode: `TEST-OP-LOWPRIO-${ts}`,
        name: "Low Priority 999/01",
        policyType: "OPERATOR_BASED",
        targetSupplierId: supB.id,
        priority: 5,
        conditions: [
          { conditionType: "OPERATOR_MCC_MNC", mcc: "999", mnc: "01", matchMode: "EXACT_MCC_MNC", priority: 1 },
        ],
      });
      const highPrio = await routingEngineService.create({
        ruleCode: `TEST-OP-HIGHPRIO-${ts}`,
        name: "High Priority 999/01",
        policyType: "OPERATOR_BASED",
        targetSupplierId: supA.id,
        priority: 1,
        conditions: [
          { conditionType: "OPERATOR_MCC_MNC", mcc: "999", mnc: "01", matchMode: "EXACT_MCC_MNC", priority: 1 },
        ],
      });
      createdRuleIds.push(lowPrio.id, highPrio.id);

      const sim = await routingEngineService.simulate({
        destinationNumber: "8801700000001",
        mcc: "999",
        mnc: "01",
        isSimulation: true,
      });
      assert.equal(sim.selectedRule?.id, highPrio.id);
      assert.equal(sim.selectedSupplier?.supplierId, supA.id);
    });

    await test("Calling-prefix routing still works when no operator rule matches", async () => {
      const sim = await routingEngineService.simulate({
        destinationNumber: "8801700000001",
      });
      assert.equal(sim.simulationStatus, "SUCCESS");
      assert.notEqual(sim.selectedRule, null);
    });

    await test("Country-based routing still works", async () => {
      const countryRule = await routingEngineService.create({
        ruleCode: `TEST-COUNTRY-SG-${ts}`,
        name: "Test Country SG",
        policyType: "COUNTRY_BASED",
        targetSupplierId: supA.id,
        priority: 1,
        conditions: [{ conditionType: "COUNTRY", operator: "EQUALS", value: "SG" }],
      });
      createdRuleIds.push(countryRule.id);

      const sim = await routingEngineService.simulate({
        destinationNumber: "+6591234567",
      });
      assert.equal(sim.selectedRule?.id, countryRule.id);
      assert.equal(sim.selectedSupplier?.supplierId, supA.id);
    });

    // ---------------------------------------------------------------
    // INGRESS INTEGRATION: SMPP & HTTP Submission + Simulator Consistency
    // ---------------------------------------------------------------
    if (smppAccount && customer) {
      await test("SMPP submission uses new MCC/MNC engine consistently with Simulator", async () => {
        const sim = await routingEngineService.simulate({
          destinationNumber: "8801700000001",
          mcc: "998",
          mnc: "01",
          metadataSource: "TRUSTED_INTERNAL",
          metadataStatus: "VERIFIED",
        });

        const res = await smppService.processSmppSubmit({
          smppAccountId: smppAccount.id,
          customerId: smppAccount.customerId,
          sourceAddr: "8801700000000",
          destinationAddr: "8801700000001",
          messageText: "MCC MNC SMPP integration test",
          networkMetadata: {
            mcc: "998",
            mnc: "01",
            metadataSource: "TRUSTED_INTERNAL",
            metadataStatus: "VERIFIED",
          },
        });
        assert.equal(res.success, true);
        assert.ok(res.messageId);
        createdMessageIds.push(res.messageId!);

        const dbMsg = await prisma.customerMessage.findUnique({ where: { messageId: res.messageId! } });
        assert.equal(dbMsg?.routeId, sim.selectedRule?.id);
        assert.equal(dbMsg?.supplierId, sim.selectedSupplier?.supplierId);
      });

      await test("HTTP submission uses new MCC/MNC engine consistently with Simulator", async () => {
        const sim = await routingEngineService.simulate({
          destinationNumber: "8801700000001",
          mcc: "998",
          mnc: "01",
          metadataSource: "HLR_LOOKUP",
          metadataStatus: "VERIFIED",
        });

        const res = await smsService.sendSms(customer, {
          to: "8801700000001",
          sender: "8801700000000",
          message: "MCC MNC HTTP integration test",
          networkMetadata: {
            mcc: "998",
            mnc: "01",
            metadataSource: "HLR_LOOKUP",
            metadataStatus: "VERIFIED",
          },
        });
        assert.ok(res.message_id);
        createdMessageIds.push(res.message_id);

        const dbMsg = await prisma.customerMessage.findUnique({ where: { messageId: res.message_id } });
        assert.equal(dbMsg?.routeId, sim.selectedRule?.id);
        assert.equal(dbMsg?.supplierId, sim.selectedSupplier?.supplierId);
      });
    }

    console.log("==================================================================");
    console.log(`  ALL MCC/MNC ROUTING TESTS PASSED! (${passed}/${total})`);
    console.log("==================================================================");
  } finally {
    // Cleanup temporary test data cleanly
    if (createdMessageIds.length > 0) {
      await prisma.customerMessage.deleteMany({ where: { messageId: { in: createdMessageIds } } }).catch(() => {});
    }
    if (createdRuleIds.length > 0) {
      await prisma.routingRule.deleteMany({ where: { id: { in: createdRuleIds } } }).catch(() => {});
    }
    if (createdSupplierIds.length > 0) {
      await prisma.supplier.deleteMany({ where: { id: { in: createdSupplierIds } } }).catch(() => {});
    }
    await prisma.$disconnect();
  }
}

runTests()
  .then(() => process.exit(0))
  .catch(() => process.exit(1));
