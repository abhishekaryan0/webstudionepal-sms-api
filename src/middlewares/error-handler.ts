import type { ErrorRequestHandler } from "express";
import { ZodError, z } from "zod";
import { Prisma } from "../generated/prisma/client.js";
import { ApiError } from "../utils/api-error.js";
import { isProd } from "../config/env.js";
import { logger } from "../utils/logger.js";

export const errorHandler: ErrorRequestHandler = (err, _req, res, _next) => {
  let statusCode = 500;
  let message = "Internal server error";
  let details: unknown;

  if (err instanceof ApiError) {
    statusCode = err.statusCode;
    message = err.message;
    details = err.details;
  } else if (err instanceof ZodError) {
    statusCode = 400;
    message = "Validation failed";
    details = z.flattenError(err);
  } else if (err instanceof Prisma.PrismaClientKnownRequestError) {
    if (err.code === "P2002") {
      statusCode = 409;
      message = "A record with this value already exists";
      details = err.meta;
    } else if (err.code === "P2025") {
      statusCode = 404;
      message = "Record not found";
    }
  }

  if (statusCode >= 500) {
    logger.error("ErrorHandler", err instanceof Error ? err.message : "Unhandled server error", {
      statusCode,
      ...(err instanceof Error && !isProd ? { stack: err.stack } : {}),
    });
  }

  res.status(statusCode).json({
    success: false,
    message,
    ...(details !== undefined && { details }),
    ...(!isProd && statusCode >= 500 && { stack: (err as Error).stack }),
  });
};
