import "dotenv/config";
import { z } from "zod";

const envSchema = z.object({
  NODE_ENV: z.enum(["development", "production", "test"]).default("development"),
  PORT: z.coerce.number().int().positive().default(5000),
  DATABASE_URL: z.string().min(1, "DATABASE_URL is required"),
  CORS_ORIGIN: z.string().default("http://localhost:3000"),
  JWT_ACCESS_SECRET: z.string().min(16).default("webstudiosms_jwt_access_secret_super_secure_key_2026"),
  JWT_REFRESH_SECRET: z.string().min(16).default("webstudiosms_jwt_refresh_secret_super_secure_key_2026"),
  ACCESS_TOKEN_EXPIRES_IN: z.string().default("15m"),
  REFRESH_TOKEN_EXPIRES_IN: z.string().default("7d"),
  COOKIE_SECRET: z.string().min(16).default("webstudiosms_cookie_secret_key_2026"),
  SUPPLIER_ENCRYPTION_KEY: z.string().min(16).default("webstudiosms_supplier_aes256_secret_key_32bytes!"),
  SMPP_PORT: z.coerce.number().int().positive().default(2775),
  SMPP_HOST: z.string().default("0.0.0.0"),
});

const parsed = envSchema.safeParse(process.env);

if (!parsed.success) {
  console.error("Invalid environment variables:", z.flattenError(parsed.error).fieldErrors);
  process.exit(1);
}

export const env = parsed.data;
export const isProd = env.NODE_ENV === "production";
