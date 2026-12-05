import assert from "node:assert/strict";
import { prisma } from "../src/lib/prisma.js";
import { operatorMasterService } from "../src/modules/switching/operator-master.service.js";
import { routingEngineService } from "../src/modules/switching/routing-engine.service.js";
import { smppService } from "../src/modules/smpp/smpp.service.js";
import { smsService } from "../src/modules/sms/sms.service.js";

async function runTests() {
  console.log("======================================================================");
  console.log("  WEBSTUDIOSMS: OPERATOR MASTER & COUNTRY-FIRST ROUTING TEST SUITE    ");
  console.log("======================================================================");

  const createdRuleIds: string[] = [];
  const createdSupplierIds: string[] = [];
  const createdMessageIds: string[] = [];
  const createdNetworkIds: string[] = [];
  const createdSyncLogIds: string[] = [];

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
    const ts = Date.now().toString(36).toUpperCase();
    const supA = await prisma.supplier.create({
      data: {
        code: `TEST-OM-SUPA-${ts}`,
        name: `Test Master Supplier A (${ts})`,
        country: "Bangladesh",
        protocol: "HTTP",
        status: "ACTIVE",
        connectionStatus: "CONNECTED",
      },
    });
    const supB = await prisma.supplier.create({
      data: {
        code: `TEST-OM-SUPB-${ts}`,
        name: `Test Master Supplier B (${ts})`,
        country: "Bangladesh",
        protocol: "HTTP",
        status: "ACTIVE",
        connectionStatus: "CONNECTED",
      },
    });
    createdSupplierIds.push(supA.id, supB.id);

    const countries = await operatorMasterService.listCountries();
    const bd = countries.find((c) => c.iso2 === "BD");
    const india = countries.find((c) => c.iso2 === "IN");
    const us = countries.find((c) => c.iso2 === "US");
    const gb = countries.find((c) => c.iso2 === "GB");

    await test("Country list retrieval returns seeded ITU-T E.212 countries", () => {
      assert.ok(countries.length >= 17);
      assert.ok(bd);
      assert.ok(india);
      assert.ok(us);
    });

    await test("Operator list retrieval by country excludes RECLAIMED & HISTORICAL by default", async () => {
      const res = await operatorMasterService.getCountryOperators(bd!.id);
      assert.ok(res.operators.length >= 4);
      assert.ok(res.operators.every((o) => o.isActive && ["OPERATIONAL", "ASSIGNED"].includes(o.assignmentStatus)));
      assert.equal(
        res.operators.some((o) => o.mnc === "05" || o.mnc === "07"),
        false
      );
    });

    await test("Multiple MCC records for one country (India: 404 & 405; US: 310, 311, 312)", async () => {
      const inRes = await operatorMasterService.getCountryOperators(india!.id);
      assert.ok(inRes.availableMccs.includes("404"));
      assert.ok(inRes.availableMccs.includes("405"));
      const usRes = await operatorMasterService.getCountryOperators(us!.id);
      assert.ok(usRes.availableMccs.includes("310"));
      assert.ok(usRes.availableMccs.includes("311"));
    });

    await test("Two-digit, three-digit, and leading-zero MNCs preserved ('01', '004', '840', '00')", async () => {
      const bdRes = await operatorMasterService.getCountryOperators(bd!.id);
      assert.ok(bdRes.operators.some((o) => o.mcc === "470" && o.mnc === "01"));

      const usRes = await operatorMasterService.getCountryOperators(us!.id, { limit: 500 });
      assert.ok(usRes.operators.some((o) => o.mcc === "310" && o.mnc === "004"));

      const inRes = await operatorMasterService.getCountryOperators(india!.id, { limit: 500 });
      assert.ok(inRes.operators.some((o) => o.mcc === "405" && o.mnc === "840"));

      const gbRes = await operatorMasterService.getCountryOperators(gb!.id, { limit: 500 });
      assert.ok(gbRes.operators.some((o) => o.mcc === "234" && o.mnc === "00"));
    });

    await test("Shared MCC (901) is kept separate from geographical country MCCs", async () => {
      const sharedRes = await operatorMasterService.getCountryOperators("SHARED");
      assert.ok(sharedRes.operators.length >= 4);
      assert.ok(sharedRes.operators.every((o) => ["901", "902", "991"].includes(o.mcc) && o.mobileCountryId === null));
      assert.ok(sharedRes.operators.some((o) => o.mcc === "901"));
    });

    await test("Invalid country/operator combination is rejected", async () => {
      const usRes = await operatorMasterService.getCountryOperators(us!.id);
      const usOp = usRes.operators[0]!;
      await assert.rejects(
        () =>
          routingEngineService.create({
            ruleCode: `TEST-MISMATCH-${ts}`,
            name: "Mismatched Country/Operator",
            policyType: "OPERATOR_BASED",
            targetSupplierId: supA.id,
            priority: 1,
            conditions: [
              {
                conditionType: "OPERATOR_MCC_MNC",
                mobileNetworkId: usOp.id,
                mobileCountryId: bd!.id, // Wrong country!
                matchMode: "EXACT_MCC_MNC",
                priority: 1,
              },
            ],
          }),
        /does not belong to the selected country/
      );
    });

    await test("Inactive / Reclaimed assignment cannot be selected in a policy", async () => {
      const reclaimed = await prisma.mobileNetwork.findFirst({
        where: { mcc: "470", isActive: false },
      });
      assert.ok(reclaimed);
      await assert.rejects(
        () =>
          routingEngineService.create({
            ruleCode: `TEST-RECL-${ts}`,
            name: "Reclaimed Operator Policy",
            policyType: "OPERATOR_BASED",
            targetSupplierId: supA.id,
            priority: 1,
            conditions: [
              {
                conditionType: "OPERATOR_MCC_MNC",
                mobileNetworkId: reclaimed!.id,
                mobileCountryId: bd!.id,
                matchMode: "EXACT_MCC_MNC",
                priority: 1,
              },
            ],
          }),
        /RECLAIMED|inactive/i
      );
    });

    await test("Duplicate operator condition within same policy is rejected", async () => {
      const bdRes = await operatorMasterService.getCountryOperators(bd!.id);
      const gp = bdRes.operators.find((o) => o.mnc === "01")!;
      await assert.rejects(
        () =>
          routingEngineService.create({
            ruleCode: `TEST-DUP-${ts}`,
            name: "Duplicate Operator Policy",
            policyType: "OPERATOR_BASED",
            targetSupplierId: supA.id,
            priority: 1,
            conditions: [
              {
                conditionType: "OPERATOR_MCC_MNC",
                mobileNetworkId: gp.id,
                mobileCountryId: bd!.id,
                matchMode: "EXACT_MCC_MNC",
                priority: 1,
              },
              {
                conditionType: "OPERATOR_MCC_MNC",
                mobileNetworkId: gp.id,
                mobileCountryId: bd!.id,
                matchMode: "EXACT_MCC_MNC",
                priority: 2,
              },
            ],
          }),
        /Duplicate operator condition/
      );
    });

    // Create a temporary master network (MCC 997, MNC 01 and 02) so routing tests don't alter live BD 470 behavior
    const testOp01 = await prisma.mobileNetwork.create({
      data: {
        mobileCountryId: bd!.id,
        operatorName: `Test BD Operator 01 (${ts})`,
        brandName: "Test01",
        mcc: "997",
        mnc: "01",
        networkType: "MOBILE",
        assignmentStatus: "ASSIGNED",
        assignmentKey: `997:01:ASSIGNED:${ts}`,
        status: "ACTIVE",
        isActive: true,
        sourceName: "TEST_FIXTURE",
      },
    });
    const testOp02 = await prisma.mobileNetwork.create({
      data: {
        mobileCountryId: bd!.id,
        operatorName: `Test BD Operator 02 (${ts})`,
        brandName: "Test02",
        mcc: "997",
        mnc: "02",
        networkType: "MOBILE",
        assignmentStatus: "ASSIGNED",
        assignmentKey: `997:02:ASSIGNED:${ts}`,
        status: "ACTIVE",
        isActive: true,
        sourceName: "TEST_FIXTURE",
      },
    });
    createdNetworkIds.push(testOp01.id, testOp02.id);

    let multiPolicyId = "";
    await test("Policy creation resolves MCC/MNC from master DB (ignores tampered browser values) & stores snapshots", async () => {
      const created = await routingEngineService.create({
        ruleCode: `TEST-MASTER-POL-${ts}`,
        name: "Test Master Linked Policy",
        policyType: "OPERATOR_BASED",
        targetSupplierId: supA.id,
        priority: 1,
        conditions: [
          {
            conditionType: "OPERATOR_MCC_MNC",
            mobileNetworkId: testOp01.id,
            mobileCountryId: bd!.id,
            mcc: "000", // Tampered value from browser must be ignored!
            mnc: "99",
            matchMode: "EXACT_MCC_MNC",
            priority: 1,
          },
          {
            conditionType: "OPERATOR_MCC_MNC",
            mobileNetworkId: testOp02.id,
            mobileCountryId: bd!.id,
            matchMode: "MCC_ONLY",
            priority: 2,
          },
        ],
      });
      multiPolicyId = created.id;
      createdRuleIds.push(created.id);

      assert.equal(created.conditions.length, 2);
      assert.equal(created.conditions[0]?.mccSnapshot, "997");
      assert.equal(created.conditions[0]?.mncSnapshot, "01");
      assert.equal(created.conditions[0]?.mobileNetworkId, testOp01.id);
      assert.equal(created.conditions[1]?.mccSnapshot, "997");
      assert.equal(created.conditions[1]?.mncSnapshot, null);
    });

    await test("Exact MCC/MNC match (997/01) wins over MCC-only and records matched rule", async () => {
      const sim = await routingEngineService.simulate({
        destinationNumber: "8801700000001",
        mcc: "997",
        mnc: "01",
        isSimulation: true,
      });
      assert.equal(sim.selectedRule?.id, multiPolicyId);
      assert.equal(sim.matchedCondition?.mobileNetworkId, testOp01.id);
      assert.equal(sim.matchedCondition?.matchMode, "EXACT_MCC_MNC");
      assert.equal(sim.selectedSupplier?.supplierId, supA.id);
    });

    await test("MCC-only match works for 997/03 (unlisted MNC under same MCC)", async () => {
      const sim = await routingEngineService.simulate({
        destinationNumber: "8801700000001",
        mcc: "997",
        mnc: "03",
        isSimulation: true,
      });
      assert.equal(sim.selectedRule?.id, multiPolicyId);
      assert.equal(sim.matchedCondition?.matchMode, "MCC_ONLY");
    });

    await test("Missing network metadata falls back cleanly to non-operator policy", async () => {
      const sim = await routingEngineService.simulate({
        destinationNumber: "8801700000001",
      });
      assert.notEqual(sim.selectedRule?.policyType, "OPERATOR_BASED");
      assert.equal(sim.fallbackUsed, true);
    });

    await test("Policy editing preserves snapshots and updates cleanly", async () => {
      const updated = await routingEngineService.update(multiPolicyId, {
        name: "Test Master Linked Policy Edited",
        targetSupplierId: supB.id,
      });
      assert.equal(updated.name, "Test Master Linked Policy Edited");
      assert.equal(updated.targetSupplierId, supB.id);
      assert.equal(updated.conditions[0]?.mccSnapshot, "997");
      assert.equal(updated.conditions[0]?.mncSnapshot, "01");
    });

    await test("Import idempotency: repeated default import creates 0 duplicates and 0 errors", async () => {
      const res = await operatorMasterService.applyImport(undefined, "IDEMPOTENCY_TEST");
      createdSyncLogIds.push(res.syncLog.id);
      assert.equal(res.stats.addedCount, 0);
      assert.equal(res.stats.updatedCount, 0);
      assert.equal(res.stats.errorCount, 0);
    });

    await test("Reclaimed assignment handling via previewImport & applyImport preserves history", async () => {
      const customImport = {
        sourceName: "TEST_BULLETIN",
        sourceVersion: `V-${ts}`,
        countries: [
          { iso2: "BD", iso3: "BGD", countryName: "Bangladesh", callingCode: "880", mcc: "470" },
        ],
        operators: [
          {
            countryIso2: "BD",
            mcc: "996",
            mnc: "01",
            operatorName: `Historical Op ${ts}`,
            assignmentStatus: "RECLAIMED",
          },
        ],
      };
      const prev = await operatorMasterService.previewImport(customImport);
      assert.equal(prev.addedCount, 1);
      assert.equal(prev.reclaimedCount, 1);

      const applied = await operatorMasterService.applyImport(customImport, "RECLAIM_TEST");
      createdSyncLogIds.push(applied.syncLog.id);

      const rec = await prisma.mobileNetwork.findFirst({ where: { mcc: "996", mnc: "01" } });
      assert.ok(rec);
      createdNetworkIds.push(rec!.id);
      assert.equal(rec!.isActive, false);
      assert.equal(rec!.assignmentStatus, "RECLAIMED");
    });

    const customer = await prisma.customer.findFirst({ where: { accountStatus: "ACTIVE" } });
    const smppAccount = await prisma.customerSmppAccount.findFirst({ where: { accountStatus: "ACTIVE" } });

    if (smppAccount && customer) {
      await test("SMPP & HTTP submissions match Simulator routing consistently", async () => {
        const sim = await routingEngineService.simulate({
          destinationNumber: "8801700000001",
          mcc: "997",
          mnc: "01",
          metadataSource: "HLR_LOOKUP",
          metadataStatus: "VERIFIED",
        });

        const smppRes = await smppService.processSmppSubmit({
          smppAccountId: smppAccount.id,
          customerId: smppAccount.customerId,
          sourceAddr: "8801700000000",
          destinationAddr: "8801700000001",
          messageText: "Master DB SMPP test",
          networkMetadata: {
            mcc: "997",
            mnc: "01",
            metadataSource: "HLR_LOOKUP",
            metadataStatus: "VERIFIED",
          },
        });
        assert.equal(smppRes.success, true);
        createdMessageIds.push(smppRes.messageId!);
        const dbSmpp = await prisma.customerMessage.findUnique({ where: { messageId: smppRes.messageId! } });
        assert.equal(dbSmpp?.routeId, sim.selectedRule?.id);
        assert.equal(dbSmpp?.supplierId, sim.selectedSupplier?.supplierId);

        const httpRes = await smsService.sendSms(customer, {
          to: "8801700000001",
          sender: "8801700000000",
          message: "Master DB HTTP test",
          networkMetadata: {
            mcc: "997",
            mnc: "01",
            metadataSource: "HLR_LOOKUP",
            metadataStatus: "VERIFIED",
          },
        });
        createdMessageIds.push(httpRes.message_id);
        const dbHttp = await prisma.customerMessage.findUnique({ where: { messageId: httpRes.message_id } });
        assert.equal(dbHttp?.routeId, sim.selectedRule?.id);
        assert.equal(dbHttp?.supplierId, sim.selectedSupplier?.supplierId);
      });
    }

    console.log("======================================================================");
    console.log(`  ALL OPERATOR MASTER & ROUTING TESTS PASSED! (${passed}/${total})`);
    console.log("======================================================================");
  } finally {
    if (createdMessageIds.length > 0) {
      await prisma.customerMessage.deleteMany({ where: { messageId: { in: createdMessageIds } } }).catch(() => {});
    }
    if (createdRuleIds.length > 0) {
      await prisma.routingRule.deleteMany({ where: { id: { in: createdRuleIds } } }).catch(() => {});
    }
    if (createdNetworkIds.length > 0) {
      await prisma.mobileNetwork.deleteMany({ where: { id: { in: createdNetworkIds } } }).catch(() => {});
    }
    if (createdSupplierIds.length > 0) {
      await prisma.supplier.deleteMany({ where: { id: { in: createdSupplierIds } } }).catch(() => {});
    }
    if (createdSyncLogIds.length > 0) {
      await prisma.operatorMasterSyncLog.deleteMany({ where: { id: { in: createdSyncLogIds } } }).catch(() => {});
    }
    await prisma.$disconnect();
  }
}

runTests()
  .then(() => process.exit(0))
  .catch(() => process.exit(1));
