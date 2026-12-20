import type { PaginatedResponse, PaginationMeta, SortOrder } from "./pagination.types.js";

export function buildPaginationMeta(
  page: number,
  limit: number,
  totalRecords: number,
): PaginationMeta {
  const safeTotal = Math.max(0, totalRecords);
  const totalPages = Math.max(1, Math.ceil(safeTotal / limit));
  return {
    page,
    limit,
    totalRecords: safeTotal,
    totalPages,
    hasNextPage: page < totalPages,
    hasPreviousPage: page > 1,
  };
}

export function buildPaginatedResponse<T>(
  data: T[],
  page: number,
  limit: number,
  totalRecords: number,
  filters?: Record<string, unknown>,
): PaginatedResponse<T> {
  return {
    success: true,
    data,
    pagination: buildPaginationMeta(page, limit, totalRecords),
    ...(filters ? { filters } : {}),
  };
}

export function buildOrderBy(
  sortBy: string,
  sortOrder: SortOrder,
  sortFieldMap?: Record<string, any>,
): any[] {
  const mapped = sortFieldMap?.[sortBy];
  if (mapped) {
    if (typeof mapped === "function") {
      return [mapped(sortOrder), { id: "desc" }];
    }
    return [{ [mapped]: sortOrder }, { id: "desc" }];
  }
  return [{ [sortBy]: sortOrder }, { id: "desc" }];
}
