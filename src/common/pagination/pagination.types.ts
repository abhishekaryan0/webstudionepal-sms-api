export type SortOrder = "asc" | "desc";

export interface PaginationMeta {
  page: number;
  limit: number;
  totalRecords: number;
  totalPages: number;
  hasNextPage: boolean;
  hasPreviousPage: boolean;
}

export interface PaginatedResponse<T> {
  success: true;
  data: T[];
  pagination: PaginationMeta;
  filters?: Record<string, unknown>;
}

export interface ParsedListQuery {
  page: number;
  limit: number;
  skip: number;
  take: number;
  search?: string;
  sortBy: string;
  sortOrder: SortOrder;
  status?: string;
  startDate?: string;
  endDate?: string;
}

export interface ParseListQueryOptions {
  defaultLimit?: number;
  maxLimit?: number;
  defaultSortBy?: string;
  defaultSortOrder?: SortOrder;
  allowedSortFields?: readonly string[];
}
