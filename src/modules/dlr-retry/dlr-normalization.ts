export type NormalizedDlrStatus =
  | "SUBMITTED"
  | "ACCEPTED"
  | "ENROUTE"
  | "DELIVERED"
  | "UNDELIVERABLE"
  | "EXPIRED"
  | "REJECTED"
  | "UNKNOWN"
  | "SUBMISSION_UNKNOWN";

export type FailureCategory = "NONE" | "TEMPORARY" | "PERMANENT" | "UNKNOWN";

export interface NormalizedDlrResult {
  rawStatus: string;
  rawErrorCode: string | null;
  normalizedStatus: NormalizedDlrStatus;
  normalizedErrorCode: string;
  failureCategory: FailureCategory;
  isFinal: boolean;
  isRetryable: boolean;
}

const PERMANENT_ERROR_CODES = new Set([
  "INVALID_DESTINATION",
  "INVALID_NUMBER",
  "INVALID_SENDER",
  "REJECTED_SENDER",
  "REGULATORY_REJECTION",
  "DND_REJECTION",
  "CONTENT_BLOCKED",
  "BLACKLISTED",
  "INSUFFICIENT_FUNDS",
  "ESME_RINVDSTADR",
  "ESME_RINVSRCADR",
  "ESME_RINVMSGID",
  "HTTP_400",
  "HTTP_401",
  "HTTP_403",
  "HTTP_404",
  "HTTP_422",
  "001", // Unknown subscriber / permanent
  "010", // Invalid destination
  "011", // Invalid sender
  "021", // DND / Blocked
]);

const TEMPORARY_ERROR_CODES = new Set([
  "ABSENT_SUBSCRIBER",
  "HANDSET_BUSY",
  "TEMPORARY_FAILURE",
  "CONGESTION",
  "NETWORK_ERROR",
  "TIMEOUT",
  "CARRIER_THROTTLED",
  "ESME_RSYSERR",
  "ESME_RTHROTTLED",
  "ESME_RMSGQFUL",
  "HTTP_429",
  "HTTP_500",
  "HTTP_502",
  "HTTP_503",
  "HTTP_504",
  "004", // Temporary network error
  "027", // Absent subscriber
  "034", // System failure / retryable
  "088", // Handset busy
]);

/**
 * Normalize supplier-specific DLR statuses and error codes into canonical RevoxTelecom states.
 * Preserves raw provider status separately and classifies temporary vs permanent failures.
 */
export function normalizeSupplierDlr(
  rawStatusInput: string | number | null | undefined,
  rawErrorCodeInput?: string | number | null,
  options?: {
    isSubmissionTimeout?: boolean;
    allowPermanentRetry?: boolean;
  }
): NormalizedDlrResult {
  const rawStatus = String(rawStatusInput ?? "UNKNOWN").trim();
  const upperStatus = rawStatus.toUpperCase();
  const rawErrorCode =
    rawErrorCodeInput !== undefined && rawErrorCodeInput !== null && String(rawErrorCodeInput).trim() !== ""
      ? String(rawErrorCodeInput).trim()
      : null;
  const upperCode = (rawErrorCode || upperStatus).toUpperCase();

  if (options?.isSubmissionTimeout || upperStatus === "SUBMISSION_UNKNOWN") {
    return {
      rawStatus,
      rawErrorCode,
      normalizedStatus: "SUBMISSION_UNKNOWN",
      normalizedErrorCode: "SUBMISSION_UNKNOWN",
      failureCategory: "UNKNOWN",
      isFinal: false,
      isRetryable: false, // Never blindly fail over on ambiguous submission
    };
  }

  if (["DELIVRD", "DELIVERED", "SUCCESS", "DELIVERED_TO_HANDSET"].includes(upperStatus)) {
    return {
      rawStatus,
      rawErrorCode,
      normalizedStatus: "DELIVERED",
      normalizedErrorCode: "000",
      failureCategory: "NONE",
      isFinal: true,
      isRetryable: false,
    };
  }

  if (["EXPIRED", "EXPIRE"].includes(upperStatus)) {
    return {
      rawStatus,
      rawErrorCode,
      normalizedStatus: "EXPIRED",
      normalizedErrorCode: upperCode || "EXPIRED",
      failureCategory: "TEMPORARY",
      isFinal: true,
      isRetryable: true,
    };
  }

  if (["ENROUTE", "SUBMITTED", "SUBMITTED_TO_CARRIER", "BUFFERED", "PENDING"].includes(upperStatus)) {
    return {
      rawStatus,
      rawErrorCode,
      normalizedStatus: "ENROUTE",
      normalizedErrorCode: upperCode || "ENROUTE",
      failureCategory: "NONE",
      isFinal: false,
      isRetryable: false,
    };
  }

  if (["ACCEPTED", "QUEUED"].includes(upperStatus)) {
    return {
      rawStatus,
      rawErrorCode,
      normalizedStatus: "ACCEPTED",
      normalizedErrorCode: upperCode || "ACCEPTED",
      failureCategory: "NONE",
      isFinal: false,
      isRetryable: false,
    };
  }

  if (["REJECTD", "REJECTED", "REJECTED_BY_CARRIER", "BLOCKED"].includes(upperStatus)) {
    const isTemp = TEMPORARY_ERROR_CODES.has(upperCode);
    return {
      rawStatus,
      rawErrorCode,
      normalizedStatus: "REJECTED",
      normalizedErrorCode: upperCode || "REJECTED",
      failureCategory: isTemp ? "TEMPORARY" : "PERMANENT",
      isFinal: true,
      isRetryable: isTemp ? true : Boolean(options?.allowPermanentRetry && !PERMANENT_ERROR_CODES.has(upperCode)),
    };
  }

  if (["UNDELIV", "UNDELIVERED", "UNDELIVERABLE", "FAILED", "FAIL"].includes(upperStatus)) {
    const isPerm = PERMANENT_ERROR_CODES.has(upperCode);
    const isTemp = !isPerm && (TEMPORARY_ERROR_CODES.has(upperCode) || upperStatus === "UNDELIV" || upperStatus === "UNDELIVERABLE" || upperStatus === "UNDELIVERED");
    const failureCategory: FailureCategory = isPerm ? "PERMANENT" : isTemp ? "TEMPORARY" : "PERMANENT";

    return {
      rawStatus,
      rawErrorCode,
      normalizedStatus: "UNDELIVERABLE",
      normalizedErrorCode: upperCode || "UNDELIV",
      failureCategory,
      isFinal: true,
      isRetryable: failureCategory === "TEMPORARY" || Boolean(options?.allowPermanentRetry && !isPerm),
    };
  }

  return {
    rawStatus,
    rawErrorCode,
    normalizedStatus: "UNKNOWN",
    normalizedErrorCode: upperCode || "UNKNOWN",
    failureCategory: "UNKNOWN",
    isFinal: false,
    isRetryable: false,
  };
}
