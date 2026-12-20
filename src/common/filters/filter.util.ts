import { ApiError } from "../../utils/api-error.js";

export function buildDateRangeCondition(
  startDate?: string,
  endDate?: string,
): { gte?: Date; lte?: Date } | undefined {
  if (!startDate && !endDate) return undefined;
  const range: { gte?: Date; lte?: Date } = {};

  if (startDate) {
    const start = new Date(startDate);
    if (Number.isNaN(start.getTime())) {
      throw ApiError.badRequest(`Invalid 'startDate' value: '${startDate}'`);
    }
    range.gte = start;
  }

  if (endDate) {
    const end = new Date(endDate);
    if (Number.isNaN(end.getTime())) {
      throw ApiError.badRequest(`Invalid 'endDate' value: '${endDate}'`);
    }
    // If date-only YYYY-MM-DD is passed, include the entire end day
    if (/^\d{4}-\d{2}-\d{2}$/.test(endDate)) {
      end.setUTCHours(23, 59, 59, 999);
    }
    range.lte = end;
  }

  if (range.gte && range.lte && range.gte > range.lte) {
    throw ApiError.badRequest("'startDate' cannot be later than 'endDate'");
  }

  return range;
}

export function normalizeEnumFilter(value?: string): string | undefined {
  if (!value) return undefined;
  const trimmed = value.trim();
  if (!trimmed || trimmed.toLowerCase() === "all") return undefined;
  return trimmed.toUpperCase();
}
