export type LogLevel = "error" | "warn" | "info" | "debug";

const LEVEL_RANK: Record<LogLevel, number> = {
  error: 0,
  warn: 1,
  info: 2,
  debug: 3,
};

const SENSITIVE_KEY_PATTERN =
  /password|secret|apikey|api_key|token|authorization|cookie|encrypted|database_url|private_key/i;

function resolveActiveLevel(): LogLevel {
  const envLevel = (process.env.LOG_LEVEL || "").toLowerCase();
  if (envLevel === "error" || envLevel === "warn" || envLevel === "info" || envLevel === "debug") {
    return envLevel;
  }
  return process.env.NODE_ENV === "production" ? "info" : "debug";
}

function redactValue(value: unknown, depth = 0): unknown {
  if (depth > 4) return "[Truncated]";
  if (value === null || value === undefined) return value;
  if (typeof value === "string") {
    if (value.startsWith("Bearer ") || value.startsWith("postgresql://")) {
      return "[REDACTED]";
    }
    return value;
  }
  if (Array.isArray(value)) {
    return value.slice(0, 25).map((item) => redactValue(item, depth + 1));
  }
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_KEY_PATTERN.test(k)) {
        out[k] = "[REDACTED]";
      } else {
        out[k] = redactValue(v, depth + 1);
      }
    }
    return out;
  }
  return value;
}

function emit(level: LogLevel, scope: string, message: string, meta?: Record<string, unknown>) {
  const activeLevel = resolveActiveLevel();
  if (LEVEL_RANK[level] > LEVEL_RANK[activeLevel]) return;

  const entry = {
    ts: new Date().toISOString(),
    level: level.toUpperCase(),
    scope,
    message,
    ...(meta ? { meta: redactValue(meta) } : {}),
  };

  if (level === "error") {
    console.error(JSON.stringify(entry));
  } else if (level === "warn") {
    console.warn(JSON.stringify(entry));
  } else {
    console.info(JSON.stringify(entry));
  }
}

export const logger = {
  error: (scope: string, message: string, meta?: Record<string, unknown>) => emit("error", scope, message, meta),
  warn: (scope: string, message: string, meta?: Record<string, unknown>) => emit("warn", scope, message, meta),
  info: (scope: string, message: string, meta?: Record<string, unknown>) => emit("info", scope, message, meta),
  debug: (scope: string, message: string, meta?: Record<string, unknown>) => emit("debug", scope, message, meta),
};
