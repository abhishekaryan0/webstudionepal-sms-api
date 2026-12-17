import { prisma } from "../../lib/prisma.js";
import { ApiError } from "../../utils/api-error.js";

interface CacheEntry<T> {
  data: T;
  expiresAt: number;
}

const CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes for stable reference datasets
const cache = new Map<string, CacheEntry<any>>();

function getCached<T>(key: string): T | null {
  const entry = cache.get(key);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    cache.delete(key);
    return null;
  }
  return entry.data as T;
}

function setCached<T>(key: string, data: T): T {
  cache.set(key, { data, expiresAt: Date.now() + CACHE_TTL_MS });
  return data;
}

export const referenceService = {
  invalidateCache() {
    cache.clear();
  },

  async listCountries(search?: string) {
    const cacheKey = "ref:countries:all";
    let all = getCached<any[]>(cacheKey);
    if (!all) {
      all = await prisma.mobileCountry.findMany({
        where: { active: true },
        orderBy: { countryName: "asc" },
        select: {
          id: true,
          countryName: true,
          iso2: true,
          iso3: true,
          callingCode: true,
          mcc: true,
          defaultCurrencyCode: true,
          active: true,
          isShared: true,
        },
      });
      setCached(cacheKey, all);
    }

    if (!search?.trim()) return all;
    const q = search.trim().toLowerCase();
    return all.filter(
      (c) =>
        c.countryName.toLowerCase().includes(q) ||
        c.iso2.toLowerCase().includes(q) ||
        c.iso3.toLowerCase().includes(q) ||
        c.callingCode.includes(q) ||
        c.mcc.includes(q)
    );
  },

  async getCountryById(countryId: string) {
    const country = await prisma.mobileCountry.findUnique({
      where: { id: countryId },
    });
    if (!country) throw ApiError.notFound("Country not found");
    return country;
  },

  async getCountryCallingCode(countryId: string) {
    const country = await this.getCountryById(countryId);
    return {
      countryId: country.id,
      countryName: country.countryName,
      iso2: country.iso2,
      callingCode: country.callingCode,
      formattedCallingCode: country.callingCode.startsWith("+") ? country.callingCode : `+${country.callingCode}`,
    };
  },

  async getCountryMccs(countryId: string) {
    await this.getCountryById(countryId);
    const networks = await prisma.mobileNetwork.findMany({
      where: { mobileCountryId: countryId, isActive: true },
      select: { mcc: true },
      distinct: ["mcc"],
      orderBy: { mcc: "asc" },
    });
    return networks.map((n) => n.mcc);
  },

  async getCountryOperators(countryId: string, params?: { mcc?: string; search?: string; limit?: number }) {
    const where: any = {
      mobileCountryId: countryId,
      isActive: true,
      assignmentStatus: { in: ["OPERATIONAL", "ASSIGNED"] },
    };
    if (params?.mcc) where.mcc = params.mcc;
    if (params?.search?.trim()) {
      const q = params.search.trim();
      where.OR = [
        { operatorName: { contains: q, mode: "insensitive" } },
        { brandName: { contains: q, mode: "insensitive" } },
        { mcc: { contains: q } },
        { mnc: { contains: q } },
      ];
    }
    return prisma.mobileNetwork.findMany({
      where,
      take: Math.min(500, params?.limit || 250),
      orderBy: [{ mcc: "asc" }, { mnc: "asc" }, { operatorName: "asc" }],
    });
  },

  async getMncsByMcc(mcc: string) {
    return prisma.mobileNetwork.findMany({
      where: { mcc, isActive: true },
      orderBy: [{ mnc: "asc" }, { operatorName: "asc" }],
      include: {
        country: { select: { id: true, countryName: true, iso2: true, callingCode: true } },
      },
    });
  },

  async listOperators(params?: { search?: string; mcc?: string; countryId?: string; limit?: number }) {
    const where: any = { isActive: true };
    if (params?.countryId) where.mobileCountryId = params.countryId;
    if (params?.mcc) where.mcc = params.mcc;
    if (params?.search?.trim()) {
      const q = params.search.trim();
      where.OR = [
        { operatorName: { contains: q, mode: "insensitive" } },
        { brandName: { contains: q, mode: "insensitive" } },
        { mcc: { contains: q } },
        { mnc: { contains: q } },
      ];
    }
    return prisma.mobileNetwork.findMany({
      where,
      take: Math.min(300, params?.limit || 100),
      orderBy: [{ mcc: "asc" }, { mnc: "asc" }],
      include: {
        country: { select: { id: true, countryName: true, iso2: true, callingCode: true } },
      },
    });
  },

  async listCurrencies(search?: string) {
    const cacheKey = "ref:currencies:all";
    let all = getCached<any[]>(cacheKey);
    if (!all) {
      all = await prisma.currency.findMany({
        where: { active: true },
        orderBy: { code: "asc" },
      });
      setCached(cacheKey, all);
    }
    if (!search?.trim()) return all;
    const q = search.trim().toLowerCase();
    return all.filter(
      (c) => c.code.toLowerCase().includes(q) || c.name.toLowerCase().includes(q) || c.symbol.toLowerCase().includes(q)
    );
  },

  async listTimezones(search?: string) {
    const cacheKey = "ref:timezones:all";
    let all = getCached<any[]>(cacheKey);
    if (!all) {
      all = await prisma.timezone.findMany({
        where: { active: true },
        orderBy: { identifier: "asc" },
      });
      setCached(cacheKey, all);
    }
    if (!search?.trim()) return all;
    const q = search.trim().toLowerCase();
    return all.filter(
      (t) =>
        t.identifier.toLowerCase().includes(q) ||
        t.displayName.toLowerCase().includes(q) ||
        t.utcOffset.toLowerCase().includes(q)
    );
  },

  async listLanguages(search?: string) {
    const cacheKey = "ref:languages:all";
    let all = getCached<any[]>(cacheKey);
    if (!all) {
      all = await prisma.language.findMany({
        where: { active: true },
        orderBy: { name: "asc" },
      });
      setCached(cacheKey, all);
    }
    if (!search?.trim()) return all;
    const q = search.trim().toLowerCase();
    return all.filter(
      (l) =>
        l.code.toLowerCase().includes(q) ||
        l.name.toLowerCase().includes(q) ||
        (l.nativeName || "").toLowerCase().includes(q)
    );
  },

  async listNetworkTypes() {
    return ["MOBILE", "MVNO", "IOT", "PRIVATE", "TEST", "RAILWAY", "SATELLITE", "FIXED", "SPECIALIZED"];
  },
};
