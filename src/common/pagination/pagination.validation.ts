import { z } from "zod";
import { ApiError } from "../../utils/api-error.js";
import type { ParsedListQuery, ParseListQueryOptions, SortOrder } from "./pagination.types.js";

export const baseListQuerySchema = z.object({
  page: z.coerce.number().int().min(1, "page must be >= 1").default(1),
  limit: z.coerce.number().int().min(1, "limit must be >= 1").max(100, "limit must be <= 100").default(25),
  search: z.string().trim().max(120).optional(),
  sortBy: z.string().trim().max(60).optional(),
  sortOrder: z.enum(["asc", "desc"]).optional(),
  status: z.string().trim().max(50).optional(),
  startDate: z.string().trim().max(40).optional(),
  endDate: z.string().trim().max(40).optional(),
});

export function parseListQuery(
  rawQuery: Record<string, unknown> | undefined,
  options: ParseListQueryOptions = {},
): ParsedListQuery {
  const {
    defaultLimit = 25,
    maxLimit = 100,
    defaultSortBy = "createdAt",
    defaultSortOrder = "desc",
    allowedSortFields = ["createdAt"],
  } = options;

  const q = rawQuery || {};

  let page = 1;
  if (q.page !== undefined && q.page !== "") {
    const parsedPage = Number(q.page);
    if (!Number.isInteger(parsedPage) || parsedPage < 1) {
      throw ApiError.badRequest("Invalid 'page' parameter: must be a positive integer");
    }
    page = parsedPage;
  }

  let limit = defaultLimit;
  if (q.limit !== undefined && q.limit !== "") {
    const parsedLimit = Number(q.limit);
    if (!Number.isInteger(parsedLimit) || parsedLimit < 1 || parsedLimit > maxLimit) {
      throw ApiError.badRequest(`Invalid 'limit' parameter: must be between 1 and ${maxLimit}`);
    }
    limit = parsedLimit;
  }

  const rawSearch = typeof q.search === "string" ? q.search.trim().slice(0, 120) : undefined;
  const search = rawSearch && rawSearch.length > 0 ? rawSearch : undefined;

  let sortBy = defaultSortBy;
  if (typeof q.sortBy === "string" && q.sortBy.trim().length > 0) {
    const candidate = q.sortBy.trim();
    if (!allowedSortFields.includes(candidate)) {
      throw ApiError.badRequest(
        `Unsupported 'sortBy' field '${candidate}'. Allowed: ${allowedSortFields.join(", ")}`,
      );
    }
    sortBy = candidate;
  }

  let sortOrder: SortOrder = defaultSortOrder;
  if (typeof q.sortOrder === "string" && q.sortOrder.trim().length > 0) {
    const lower = q.sortOrder.trim().toLowerCase();
    if (lower !== "asc" && lower !== "desc") {
      throw ApiError.badRequest("Invalid 'sortOrder' parameter: must be 'asc' or 'desc'");
    }
    sortOrder = lower;
  }

  const rawStatus = typeof q.status === "string" ? q.status.trim() : undefined;
  const status = rawStatus && rawStatus.length > 0 && rawStatus.toLowerCase() !== "all" ? rawStatus : undefined;

  const startDate = typeof q.startDate === "string" && q.startDate.trim() ? q.startDate.trim() : undefined;
  const endDate = typeof q.endDate === "string" && q.endDate.trim() ? q.endDate.trim() : undefined;

  return {
    page,
    limit,
    skip: (page - 1) * limit,
    take: limit,
    search,
    sortBy,
    sortOrder,
    status,
    startDate,
    endDate,
  };
}
