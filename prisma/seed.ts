import "dotenv/config";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { prisma } from "../src/lib/prisma.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

interface SeedCountry {
  iso2: string;
  iso3: string;
  countryName: string;
  callingCode: string;
  region?: string | null;
  mcc: string;
  active: boolean;
}

interface SeedNetwork {
  mcc: string;
  mnc: string;
  plmn: string;
  countryIso2: string | null;
  operatorName: string;
  brandName?: string | null;
  networkName?: string | null;
  networkType: string;
  assignmentStatus: string;
  active: boolean;
  tadig?: string | null;
  sourceName: string;
  sourceReference: string;
  sourceUpdatedAt?: string | null;
}

interface SeedMetadata {
  datasetName: string;
  sourceName: string;
  sourceUrl: string;
  sourceLicense: string;
  attributionText: string;
  sourceDatasetUpdatedAt: string;
  verificationDate: string;
  countryRecordCount: number;
  networkRecordCount: number;
}

const MCC_REGEX = /^[0-9]{3}$/;
const MNC_REGEX = /^[0-9]{2,3}$/;

function buildStableAssignmentKey(mcc: string, mnc: string, assignmentStatus: string, operatorName: string): string {
  if (["OPERATIONAL", "ASSIGNED", "RESERVED", "TESTING", "UNKNOWN"].includes(assignmentStatus)) {
    return `${mcc}:${mnc}:${assignmentStatus}`;
  }
  const slug = operatorName
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .slice(0, 32);
  return `${mcc}:${mnc}:${assignmentStatus}:${slug}`;
}

export async function runSeed() {
  const seedDataDir = path.join(__dirname, "seed-data");
  const countries: SeedCountry[] = JSON.parse(fs.readFileSync(path.join(seedDataDir, "countries.json"), "utf8"));
  const networks: SeedNetwork[] = JSON.parse(fs.readFileSync(path.join(seedDataDir, "mobile-networks.json"), "utf8"));
  const metadata: SeedMetadata = JSON.parse(fs.readFileSync(path.join(seedDataDir, "metadata.json"), "utf8"));

  const now = new Date();
  const sourcePubDate = metadata.sourceDatasetUpdatedAt ? new Date(metadata.sourceDatasetUpdatedAt) : now;

  // -------------------------------------------------------------------------
  // 1. VALIDATE & SEED COUNTRIES (IDEMPOTENT)
  // -------------------------------------------------------------------------
  const existingCountries = await prisma.mobileCountry.findMany();
  const countryByIso2 = new Map(existingCountries.map((c) => [c.iso2.toUpperCase(), c]));
  const countryByIso3 = new Map(existingCountries.map((c) => [c.iso3.toUpperCase(), c]));

  const countriesToCreate: any[] = [];
  const countriesToUpdate: Array<{ id: string; data: any }> = [];
  let countriesCreated = 0;
  let countriesUpdated = 0;

  for (const c of countries) {
    const iso2 = c.iso2.trim().toUpperCase();
    const iso3 = c.iso3.trim().toUpperCase();
    const existing = countryByIso2.get(iso2) || countryByIso3.get(iso3);

    if (!existing) {
      countriesToCreate.push({
        countryName: c.countryName.trim(),
        iso2,
        iso3,
        callingCode: c.callingCode.trim() || "0",
        mcc: c.mcc.trim() || "000",
        status: c.active ? "ACTIVE" : "INACTIVE",
        active: Boolean(c.active),
        isShared: false,
      });
      countriesCreated++;
    } else {
      const changed =
        existing.countryName !== c.countryName.trim() ||
        existing.mcc !== c.mcc.trim() ||
        existing.active !== Boolean(c.active) ||
        (existing.callingCode === "0" && c.callingCode !== "0");
      if (changed) {
        countriesToUpdate.push({
          id: existing.id,
          data: {
            countryName: c.countryName.trim(),
            callingCode: existing.callingCode && existing.callingCode !== "0" ? existing.callingCode : c.callingCode.trim() || "0",
            mcc: c.mcc.trim() || existing.mcc,
            active: Boolean(c.active),
            status: c.active ? "ACTIVE" : "INACTIVE",
          },
        });
        countriesUpdated++;
      }
    }
  }

  if (countriesToCreate.length > 0) {
    await prisma.mobileCountry.createMany({ data: countriesToCreate, skipDuplicates: true });
  }
  for (let i = 0; i < countriesToUpdate.length; i += 20) {
    const chunk = countriesToUpdate.slice(i, i + 20);
    await Promise.all(chunk.map((u) => prisma.mobileCountry.update({ where: { id: u.id }, data: u.data })));
  }

  // Reload canonical country map
  const allCountries = await prisma.mobileCountry.findMany();
  const countryIdMap = new Map(allCountries.map((c) => [c.iso2.toUpperCase(), c.id]));

  // -------------------------------------------------------------------------
  // 2. VALIDATE & SEED MOBILE NETWORKS (IDEMPOTENT, PRESERVING POLICY FKS)
  // -------------------------------------------------------------------------
  const existingNetworks = await prisma.mobileNetwork.findMany();
  const networkByKey = new Map<string, (typeof existingNetworks)[0]>();
  const networkByPlmn = new Map<string, (typeof existingNetworks)[0]>();

  for (const n of existingNetworks) {
    if (n.assignmentKey) networkByKey.set(n.assignmentKey, n);
    // Track primary active/existing record by MCC:MNC to prevent duplicates when migrating from ASSIGNED -> OPERATIONAL
    if (!networkByPlmn.has(`${n.mcc}:${n.mnc}`)) {
      networkByPlmn.set(`${n.mcc}:${n.mnc}`, n);
    }
  }

  let invalidMccCount = 0;
  let invalidMncCount = 0;
  let missingCountryRefs = 0;
  let duplicateAssignments = 0;
  let leadingZeroCount = 0;
  let missingSourceAttribution = 0;

  let networksCreated = 0;
  let networksUpdated = 0;
  let operationalCount = 0;
  let nonOperationalCount = 0;
  let reservedCount = 0;
  let testingCount = 0;
  let unknownCount = 0;
  let sharedMccCount = 0;

  const seenKeys = new Set<string>();
  const networksToCreate: any[] = [];
  const networksToUpdate: Array<{ id: string; data: any }> = [];

  for (const n of networks) {
    const mcc = String(n.mcc ?? "").trim();
    const mnc = String(n.mnc ?? "").trim();

    if (!MCC_REGEX.test(mcc)) {
      invalidMccCount++;
      continue;
    }
    if (!MNC_REGEX.test(mnc)) {
      invalidMncCount++;
      continue;
    }
    if (mnc.startsWith("0")) {
      leadingZeroCount++;
    }
    if (!n.sourceName || !n.sourceReference) {
      missingSourceAttribution++;
    }

    let mobileCountryId: string | null = null;
    if (n.countryIso2) {
      mobileCountryId = countryIdMap.get(n.countryIso2.trim().toUpperCase()) || null;
      if (!mobileCountryId) {
        missingCountryRefs++;
        continue;
      }
    } else {
      sharedMccCount++;
    }

    const status = (n.assignmentStatus || "UNKNOWN").trim().toUpperCase();
    const key = buildStableAssignmentKey(mcc, mnc, status, n.operatorName);
    if (seenKeys.has(key)) {
      duplicateAssignments++;
      continue;
    }
    seenKeys.add(key);

    if (status === "OPERATIONAL") operationalCount++;
    else if (status === "RESERVED") reservedCount++;
    else if (status === "TESTING") testingCount++;
    else if (status === "UNKNOWN") unknownCount++;
    else nonOperationalCount++;

    const isActive = Boolean(n.active) && status === "OPERATIONAL";
    const opName = n.operatorName.trim();
    const brandName = n.brandName?.trim() || null;
    const netName = n.networkName?.trim() || brandName;
    const netType = (n.networkType || "MOBILE").trim().toUpperCase();

    const existing = networkByKey.get(key) || networkByPlmn.get(`${mcc}:${mnc}`);
    if (!existing) {
      networksToCreate.push({
        mobileCountryId,
        operatorName: opName,
        networkName: netName,
        brandName,
        mcc,
        mnc,
        networkType: netType,
        assignmentStatus: status,
        assignmentKey: key,
        status: isActive ? "ACTIVE" : "INACTIVE",
        isActive,
        sourceName: n.sourceName,
        sourceReference: n.sourceReference,
        sourcePublicationDate: n.sourceUpdatedAt ? new Date(n.sourceUpdatedAt) : sourcePubDate,
        lastVerifiedAt: now,
        effectiveTo: isActive ? null : now,
      });
      networksCreated++;
    } else {
      // Do not overwrite manual administrator overrides during seed
      if (existing.sourceName === "ADMIN_OVERRIDE") {
        continue;
      }
      const changed =
        existing.operatorName !== opName ||
        (existing.brandName || null) !== brandName ||
        existing.networkType !== netType ||
        existing.assignmentStatus !== status ||
        existing.assignmentKey !== key ||
        existing.isActive !== isActive ||
        existing.mobileCountryId !== mobileCountryId ||
        existing.sourceName !== n.sourceName;

      if (changed) {
        networksToUpdate.push({
          id: existing.id,
          data: {
            mobileCountryId,
            operatorName: opName,
            networkName: netName,
            brandName,
            networkType: netType,
            assignmentStatus: status,
            assignmentKey: key,
            status: isActive ? "ACTIVE" : "INACTIVE",
            isActive,
            sourceName: n.sourceName,
            sourceReference: n.sourceReference,
            sourcePublicationDate: n.sourceUpdatedAt ? new Date(n.sourceUpdatedAt) : sourcePubDate,
            lastVerifiedAt: now,
            effectiveTo: isActive ? null : existing.effectiveTo || now,
          },
        });
        networksUpdated++;
      }
    }
  }

  if (invalidMccCount > 0 || invalidMncCount > 0 || missingCountryRefs > 0) {
    console.error("CRITICAL SEED VALIDATION FAILURE:", {
      invalidMccCount,
      invalidMncCount,
      missingCountryRefs,
    });
    process.exit(1);
  }

  // Batch insert new networks in chunks of 500
  for (let i = 0; i < networksToCreate.length; i += 500) {
    await prisma.mobileNetwork.createMany({
      data: networksToCreate.slice(i, i + 500),
      skipDuplicates: true,
    });
  }

  // Batch update existing networks in chunks of 25
  for (let i = 0; i < networksToUpdate.length; i += 25) {
    const chunk = networksToUpdate.slice(i, i + 25);
    await Promise.all(chunk.map((u) => prisma.mobileNetwork.update({ where: { id: u.id }, data: u.data })));
  }

  const totalImportedNetworks = networksCreated + networksUpdated + (networks.length - networksCreated - networksUpdated);

  // Record sync log
  await prisma.operatorMasterSyncLog.create({
    data: {
      sourceName: metadata.sourceName,
      sourceReference: metadata.sourceUrl,
      sourceVersion: metadata.sourceDatasetUpdatedAt,
      status: "COMPLETED",
      totalProcessed: networks.length,
      addedCount: networksCreated,
      updatedCount: networksUpdated,
      reclaimedCount: nonOperationalCount,
      unchangedCount: networks.length - networksCreated - networksUpdated,
      errorCount: invalidMccCount + invalidMncCount + missingCountryRefs,
      summaryJson: {
        countriesTotal: countries.length,
        countriesCreated,
        countriesUpdated,
        operationalCount,
        nonOperationalCount,
        reservedCount,
        testingCount,
        unknownCount,
        sharedMccCount,
      },
      performedBy: "PRISMA_SEED",
      completedAt: now,
    },
  });

  // Seed Currencies, Timezones, and Languages (idempotent, skipDuplicates)
  const currenciesPath = path.join(seedDataDir, "currencies.json");
  const timezonesPath = path.join(seedDataDir, "timezones.json");
  const languagesPath = path.join(seedDataDir, "languages.json");

  let currenciesSeeded = 0;
  let timezonesSeeded = 0;
  let languagesSeeded = 0;

  if (fs.existsSync(currenciesPath)) {
    const currenciesData: Array<{ code: string; name: string; symbol: string; decimalPrecision: number }> = JSON.parse(
      fs.readFileSync(currenciesPath, "utf-8")
    );
    const res = await prisma.currency.createMany({
      data: currenciesData.map((c) => ({
        code: c.code,
        name: c.name,
        symbol: c.symbol,
        decimalPrecision: c.decimalPrecision,
        active: true,
        sourceName: "ISO 4217",
      })),
      skipDuplicates: true,
    });
    currenciesSeeded = res.count;
  }

  if (fs.existsSync(timezonesPath)) {
    const tzData: Array<{ identifier: string; displayName: string; utcOffset: string; region?: string }> = JSON.parse(
      fs.readFileSync(timezonesPath, "utf-8")
    );
    const res = await prisma.timezone.createMany({
      data: tzData.map((t) => ({
        identifier: t.identifier,
        displayName: t.displayName,
        utcOffset: t.utcOffset,
        region: t.region || null,
        active: true,
      })),
      skipDuplicates: true,
    });
    timezonesSeeded = res.count;
  }

  if (fs.existsSync(languagesPath)) {
    const langData: Array<{ code: string; name: string; nativeName?: string }> = JSON.parse(
      fs.readFileSync(languagesPath, "utf-8")
    );
    const res = await prisma.language.createMany({
      data: langData.map((l) => ({
        code: l.code,
        name: l.name,
        nativeName: l.nativeName || null,
        active: true,
      })),
      skipDuplicates: true,
    });
    languagesSeeded = res.count;
  }

  console.log("\n==================================================");
  console.log("MCC/MNC SEED SUMMARY");
  console.log("==================================================");
  console.log("Countries:");
  console.log(`- Total imported: ${countries.length}`);
  console.log(`- Total created:  ${countriesCreated}`);
  console.log(`- Total updated:  ${countriesUpdated}`);
  console.log("\nNetworks:");
  console.log(`- Total imported:         ${totalImportedNetworks}`);
  console.log(`- Total created:          ${networksCreated}`);
  console.log(`- Total updated:          ${networksUpdated}`);
  console.log(`- Operational records:    ${operationalCount}`);
  console.log(`- Non-operational:        ${nonOperationalCount}`);
  console.log(`- Reserved records:       ${reservedCount}`);
  console.log(`- Testing records:        ${testingCount}`);
  console.log(`- Unknown-status records: ${unknownCount}`);
  console.log(`- Shared MCC records:     ${sharedMccCount}`);
  console.log("\nValidation:");
  console.log(`- Invalid MCC records:         ${invalidMccCount}`);
  console.log(`- Invalid MNC records:         ${invalidMncCount}`);
  console.log(`- Missing country references:  ${missingCountryRefs}`);
  console.log(`- Duplicate assignments:       ${duplicateAssignments}`);
  console.log(`- Leading-zero MNCs preserved: ${leadingZeroCount}`);
  console.log(`- Missing source attribution:  ${missingSourceAttribution}`);
  console.log("\nReference Data:");
  console.log(`- Currencies created:          ${currenciesSeeded}`);
  console.log(`- Timezones created:           ${timezonesSeeded}`);
  console.log(`- Languages created:           ${languagesSeeded}`);
  console.log("==================================================\n");

  return {
    countriesTotal: countries.length,
    countriesCreated,
    countriesUpdated,
    networksTotal: networks.length,
    networksCreated,
    networksUpdated,
    operationalCount,
    nonOperationalCount,
    reservedCount,
    testingCount,
    unknownCount,
    sharedMccCount,
    invalidMccCount,
    invalidMncCount,
    missingCountryRefs,
    duplicateAssignments,
    leadingZeroCount,
    missingSourceAttribution,
  };
}

// Run directly when invoked via CLI (`npx prisma db seed` / `npm run prisma:seed`)
const isDirectExecution =
  Boolean(process.argv[1]) &&
  /[/\\]seed\.(ts|js)$/.test(process.argv[1]);

if (isDirectExecution) {
  runSeed()
    .then(async () => {
      await prisma.$disconnect();
      process.exit(0);
    })
    .catch(async (err) => {
      console.error("Seed failed:", err);
      await prisma.$disconnect();
      process.exit(1);
    });
}
