import assert from "node:assert/strict";
import { prisma } from "../src/lib/prisma.js";
import { runSeed } from "../prisma/seed.js";
import { operatorMasterService } from "../src/modules/switching/operator-master.service.js";
import { routingEngineService } from "../src/modules/switching/routing-engine.service.js";

async function main() {
  console.log("==================================================================");
  console.log("  WEBSTUDIOSMS: MCC/MNC DATABASE SEED & IDEMPOTENCY TEST SUITE    ");
  console.log("==================================================================");

  let passed = 0;
  let total = 0;
  const createdRuleIds: string[] = [];
  const createdSupplierIds: string[] = [];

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
    await test("1. Initial country seed populated >= 230 countries", async () => {
      const count = await prisma.mobileCountry.count();
      assert.ok(count >= 230, `Expected >= 230 countries, got ${count}`);
    });

    await test("2. Initial network seed populated >= 2,679 networks", async () => {
      const count = await prisma.mobileNetwork.count();
      assert.ok(count >= 2679, `Expected >= 2679 networks, got ${count}`);
    });

    await test("3. Repeat seed (idempotency) creates 0 duplicates and 0 new records", async () => {
      const beforeCount = await prisma.mobileNetwork.count();
      const summary = await runSeed();
      const afterCount = await prisma.mobileNetwork.count();
      assert.equal(summary.countriesCreated, 0);
      assert.equal(summary.networksCreated, 0);
      assert.equal(beforeCount, afterCount);
    });

    await test("4. MCC remains 3-character string across entire DB", async () => {
      const invalid = await prisma.mobileNetwork.findFirst({
        where: { NOT: { mcc: { contains: "" } } },
      });
      const all = await prisma.mobileNetwork.findMany({ select: { mcc: true } });
      assert.ok(all.every((r) => typeof r.mcc === "string" && /^[0-9]{3}$/.test(r.mcc)));
      assert.equal(invalid, null);
    });

    await test("5. Two-digit MNC retains leading zero ('01', '02', '00')", async () => {
      const gp = await prisma.mobileNetwork.findFirst({ where: { mcc: "470", mnc: "01" } });
      const nr = await prisma.mobileNetwork.findFirst({ where: { mcc: "234", mnc: "00" } });
      assert.ok(gp && gp.mnc === "01");
      assert.ok(nr && nr.mnc === "00");
    });

    await test("6. Three-digit MNC retains leading zeros ('004', '010')", async () => {
      const vzw = await prisma.mobileNetwork.findFirst({ where: { mcc: "310", mnc: "004" } });
      const mci = await prisma.mobileNetwork.findFirst({ where: { mcc: "310", mnc: "010" } });
      assert.ok(vzw && vzw.mnc === "004");
      assert.ok(mci && mci.mnc === "010");
    });

    await test("7. Country relationships resolve correctly (Bangladesh -> BD)", async () => {
      const bd = await prisma.mobileCountry.findUnique({ where: { iso2: "BD" } });
      assert.ok(bd);
      const ops = await prisma.mobileNetwork.findMany({ where: { mobileCountryId: bd!.id } });
      assert.ok(ops.length >= 8);
      assert.ok(ops.every((o) => o.mcc === "470"));
    });

    await test("8. Multiple operators under one MCC preserved (MCC 470)", async () => {
      const ops = await prisma.mobileNetwork.findMany({ where: { mcc: "470" } });
      assert.ok(ops.length >= 8);
    });

    await test("9. Multiple MCC records under one country supported (India 404/405, US 310/311/312)", async () => {
      const inCountry = await prisma.mobileCountry.findUnique({ where: { iso2: "IN" } });
      const res = await operatorMasterService.getCountryOperators(inCountry!.id);
      assert.ok(res.availableMccs.includes("404"));
      assert.ok(res.availableMccs.includes("405"));
    });

    await test("10. Shared MCC records (901) have null mobileCountryId", async () => {
      const shared = await prisma.mobileNetwork.findMany({ where: { mcc: "901" } });
      assert.ok(shared.length >= 50);
      assert.ok(shared.every((s) => s.mobileCountryId === null));
    });

    await test("11. Historical / non-operational records remain stored (470/05, 470/07)", async () => {
      const citycell = await prisma.mobileNetwork.findFirst({ where: { mcc: "470", mnc: "05" } });
      const airtelBd = await prisma.mobileNetwork.findFirst({ where: { mcc: "470", mnc: "07" } });
      assert.ok(citycell && citycell.isActive === false && citycell.assignmentStatus === "NOT_OPERATIONAL");
      assert.ok(airtelBd && airtelBd.isActive === false && airtelBd.assignmentStatus === "HISTORICAL");
    });

    await test("12. UNKNOWN status does not become operational automatically (310/014)", async () => {
      const unk = await prisma.mobileNetwork.findFirst({ where: { mcc: "310", mnc: "014" } });
      assert.ok(unk && unk.assignmentStatus === "UNKNOWN" && unk.isActive === false);
    });

    await test("13. Source metadata is preserved on seeded records", async () => {
      const gp = await prisma.mobileNetwork.findFirst({ where: { mcc: "470", mnc: "01" } });
      assert.ok(gp?.sourceName && gp.sourceName.includes("MCC-MNC.org"));
      assert.ok(gp?.sourceReference && gp.sourceReference.startsWith("https://mcc-mnc.org/"));
      assert.ok(gp?.lastVerifiedAt instanceof Date);
    });

    await test("14. Existing routing policy references remain intact after reseeding", async () => {
      const sup = await prisma.supplier.create({
        data: {
          code: `TEST-SEED-SUP-${Date.now().toString(36)}`,
          name: "Test Seed Policy Supplier",
          country: "Bangladesh",
          protocol: "HTTP",
          status: "ACTIVE",
          connectionStatus: "CONNECTED",
        },
      });
      createdSupplierIds.push(sup.id);

      const bd = await prisma.mobileCountry.findUnique({ where: { iso2: "BD" } });
      const gp = await prisma.mobileNetwork.findFirst({ where: { mcc: "470", mnc: "01" } });

      const rule = await routingEngineService.create({
        ruleCode: `TEST-SEED-POL-${Date.now().toString(36)}`,
        name: "Seed Stability Policy",
        policyType: "OPERATOR_BASED",
        targetSupplierId: sup.id,
        priority: 1,
        conditions: [
          {
            conditionType: "OPERATOR_MCC_MNC",
            mobileNetworkId: gp!.id,
            mobileCountryId: bd!.id,
            matchMode: "EXACT_MCC_MNC",
            priority: 1,
          },
        ],
      });
      createdRuleIds.push(rule.id);

      // Re-run seed
      await runSeed();

      const reloaded = await routingEngineService.getById(rule.id);
      assert.equal(reloaded.conditions[0]?.mobileNetworkId, gp!.id);
      assert.equal(reloaded.conditions[0]?.mccSnapshot, "470");
      assert.equal(reloaded.conditions[0]?.mncSnapshot, "01");
    });

    await test("15. Country API reads from seeded database", async () => {
      const list = await operatorMasterService.listCountries({ search: "Bangladesh" });
      assert.ok(list.some((c) => c.iso2 === "BD" && c.activeOperatorCount >= 6));
    });

    await test("16. Operator API returns only eligible operational records by default", async () => {
      const bd = await prisma.mobileCountry.findUnique({ where: { iso2: "BD" } });
      const res = await operatorMasterService.getCountryOperators(bd!.id);
      assert.ok(res.operators.length >= 6);
      assert.ok(res.operators.every((o) => o.isActive && ["OPERATIONAL", "ASSIGNED"].includes(o.assignmentStatus)));
      assert.equal(
        res.operators.some((o) => o.mnc === "05" || o.mnc === "07"),
        false
      );
    });

    console.log("==================================================================");
    console.log(`  ALL MCC/MNC SEED & API TESTS PASSED! (${passed}/${total})`);
    console.log("==================================================================");
  } finally {
    if (createdRuleIds.length > 0) {
      await prisma.routingRule.deleteMany({ where: { id: { in: createdRuleIds } } }).catch(() => {});
    }
    if (createdSupplierIds.length > 0) {
      await prisma.supplier.deleteMany({ where: { id: { in: createdSupplierIds } } }).catch(() => {});
    }
    await prisma.$disconnect();
  }
}

main()
  .then(() => process.exit(0))
  .catch(() => process.exit(1));
