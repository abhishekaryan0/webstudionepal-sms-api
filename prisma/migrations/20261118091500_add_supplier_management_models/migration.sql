-- CreateEnum
CREATE TYPE "SupplierProtocol" AS ENUM ('HTTP', 'SMPP');

-- CreateEnum
CREATE TYPE "SupplierStatus" AS ENUM ('ACTIVE', 'INACTIVE', 'SUSPENDED', 'MAINTENANCE');

-- CreateEnum
CREATE TYPE "SupplierConnectionStatus" AS ENUM ('CONNECTED', 'DEGRADED', 'DISCONNECTED', 'TESTING');

-- CreateEnum
CREATE TYPE "AuthMethod" AS ENUM ('API_KEY', 'BEARER', 'BASIC', 'SMPP_CREDENTIALS', 'QUERY_PARAM', 'CUSTOM');

-- CreateEnum
CREATE TYPE "EndpointType" AS ENUM ('SEND_SMS', 'GET_BALANCE', 'GET_REPORT', 'GET_SMS', 'DLR_CALLBACK', 'PING_HEALTH');

-- CreateEnum
CREATE TYPE "HttpMethod" AS ENUM ('GET', 'POST', 'PUT', 'DELETE');

-- CreateEnum
CREATE TYPE "DlrMode" AS ENUM ('POLL', 'PUSH', 'SMPP_DELIVER_SM', 'NONE');

-- CreateTable
CREATE TABLE "suppliers" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "company_name" TEXT,
    "country" TEXT NOT NULL,
    "supported_destinations" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "protocol" "SupplierProtocol" NOT NULL DEFAULT 'HTTP',
    "api_base_url" TEXT,
    "auth_method" "AuthMethod" NOT NULL DEFAULT 'API_KEY',
    "status" "SupplierStatus" NOT NULL DEFAULT 'ACTIVE',
    "connection_status" "SupplierConnectionStatus" NOT NULL DEFAULT 'DISCONNECTED',
    "default_currency" TEXT NOT NULL DEFAULT 'USD',
    "tps_limit" INTEGER NOT NULL DEFAULT 100,
    "timeout_ms" INTEGER NOT NULL DEFAULT 3500,
    "retry_count" INTEGER NOT NULL DEFAULT 3,
    "dlr_supported" BOOLEAN NOT NULL DEFAULT true,
    "balance_monitoring" BOOLEAN NOT NULL DEFAULT true,
    "current_tps" INTEGER NOT NULL DEFAULT 0,
    "latency_ms" INTEGER NOT NULL DEFAULT 0,
    "daily_traffic" BIGINT NOT NULL DEFAULT 0,
    "delivery_success_rate" DOUBLE PRECISION NOT NULL DEFAULT 100.0,
    "default_sender_id" TEXT DEFAULT 'WEBSTUDIOSMS',
    "notes" TEXT,
    "metadata" JSONB,
    "created_by_id" TEXT,
    "updated_by_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "suppliers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "supplier_connections" (
    "id" TEXT NOT NULL,
    "supplier_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "protocol" "SupplierProtocol" NOT NULL,
    "host" TEXT NOT NULL,
    "port" INTEGER NOT NULL,
    "endpoint_path" TEXT,
    "status" "SupplierConnectionStatus" NOT NULL DEFAULT 'DISCONNECTED',
    "bind_type" TEXT,
    "max_sessions" INTEGER NOT NULL DEFAULT 1,
    "active_sessions" INTEGER NOT NULL DEFAULT 0,
    "latency_ms" INTEGER NOT NULL DEFAULT 0,
    "last_ping_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "supplier_connections_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "supplier_credentials" (
    "id" TEXT NOT NULL,
    "supplier_id" TEXT NOT NULL,
    "auth_method" "AuthMethod" NOT NULL,
    "username" TEXT,
    "encrypted_password" TEXT,
    "encrypted_api_key" TEXT,
    "encrypted_secret" TEXT,
    "token" TEXT,
    "header_name" TEXT,
    "key_id" TEXT,
    "iv" TEXT,
    "auth_tag" TEXT,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "expires_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "supplier_credentials_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "supplier_api_endpoints" (
    "id" TEXT NOT NULL,
    "supplier_id" TEXT NOT NULL,
    "endpoint_type" "EndpointType" NOT NULL,
    "name" TEXT NOT NULL,
    "http_method" "HttpMethod" NOT NULL DEFAULT 'POST',
    "path" TEXT NOT NULL,
    "full_url" TEXT,
    "headers" JSONB,
    "query_params" JSONB,
    "body_template" JSONB,
    "timeout_ms" INTEGER NOT NULL DEFAULT 3500,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "supplier_api_endpoints_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "supplier_routes" (
    "id" TEXT NOT NULL,
    "supplier_id" TEXT NOT NULL,
    "route_name" TEXT NOT NULL,
    "route_code" TEXT NOT NULL,
    "prefix" TEXT NOT NULL,
    "priority" INTEGER NOT NULL DEFAULT 1,
    "weight" INTEGER NOT NULL DEFAULT 100,
    "cost_per_sms" DECIMAL(10,6) NOT NULL DEFAULT 0.0100,
    "status" TEXT NOT NULL DEFAULT 'Active',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "supplier_routes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "supplier_rates" (
    "id" TEXT NOT NULL,
    "supplier_id" TEXT NOT NULL,
    "country" TEXT NOT NULL,
    "mcc" TEXT,
    "mnc" TEXT,
    "operator" TEXT,
    "prefix" TEXT NOT NULL,
    "rate" DECIMAL(10,6) NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'USD',
    "effective_from" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "effective_to" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "supplier_rates_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "supplier_balances" (
    "id" TEXT NOT NULL,
    "supplier_id" TEXT NOT NULL,
    "balance" DECIMAL(14,4) NOT NULL DEFAULT 0.0,
    "gift_balance" DECIMAL(14,4) NOT NULL DEFAULT 0.0,
    "currency" TEXT NOT NULL DEFAULT 'USD',
    "low_balance_threshold" DECIMAL(14,4),
    "last_checked_at" TIMESTAMP(3),
    "last_sync_status" TEXT,
    "last_sync_error" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "supplier_balances_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "supplier_transactions" (
    "id" TEXT NOT NULL,
    "supplier_id" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "amount" DECIMAL(14,4) NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'USD',
    "balance_before" DECIMAL(14,4) NOT NULL,
    "balance_after" DECIMAL(14,4) NOT NULL,
    "reference" TEXT,
    "description" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "supplier_transactions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "supplier_request_logs" (
    "id" TEXT NOT NULL,
    "supplier_id" TEXT NOT NULL,
    "endpoint" TEXT NOT NULL,
    "method" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "headers" JSONB,
    "request_payload" JSONB,
    "ip_address" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "supplier_request_logs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "supplier_response_logs" (
    "id" TEXT NOT NULL,
    "supplier_id" TEXT NOT NULL,
    "request_log_id" TEXT,
    "status_code" INTEGER NOT NULL,
    "response_payload" JSONB,
    "latency_ms" INTEGER NOT NULL,
    "is_success" BOOLEAN NOT NULL,
    "error_message" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "supplier_response_logs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "supplier_dlr_configurations" (
    "id" TEXT NOT NULL,
    "supplier_id" TEXT NOT NULL,
    "mode" "DlrMode" NOT NULL DEFAULT 'PUSH',
    "callback_url" TEXT,
    "poll_interval_seconds" INTEGER,
    "batch_size" INTEGER NOT NULL DEFAULT 50,
    "field_mapping" JSONB,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "supplier_dlr_configurations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "supplier_health_logs" (
    "id" TEXT NOT NULL,
    "supplier_id" TEXT NOT NULL,
    "status" "SupplierConnectionStatus" NOT NULL,
    "latency_ms" INTEGER NOT NULL,
    "http_status" INTEGER,
    "error_message" TEXT,
    "checked_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "supplier_health_logs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "suppliers_code_key" ON "suppliers"("code");

-- CreateIndex
CREATE INDEX "suppliers_status_idx" ON "suppliers"("status");

-- CreateIndex
CREATE INDEX "suppliers_protocol_idx" ON "suppliers"("protocol");

-- CreateIndex
CREATE INDEX "suppliers_country_idx" ON "suppliers"("country");

-- CreateIndex
CREATE INDEX "supplier_connections_supplier_id_idx" ON "supplier_connections"("supplier_id");

-- CreateIndex
CREATE INDEX "supplier_connections_protocol_idx" ON "supplier_connections"("protocol");

-- CreateIndex
CREATE INDEX "supplier_credentials_supplier_id_idx" ON "supplier_credentials"("supplier_id");

-- CreateIndex
CREATE INDEX "supplier_api_endpoints_supplier_id_idx" ON "supplier_api_endpoints"("supplier_id");

-- CreateIndex
CREATE UNIQUE INDEX "supplier_api_endpoints_supplier_id_endpoint_type_key" ON "supplier_api_endpoints"("supplier_id", "endpoint_type");

-- CreateIndex
CREATE INDEX "supplier_routes_supplier_id_idx" ON "supplier_routes"("supplier_id");

-- CreateIndex
CREATE INDEX "supplier_routes_prefix_idx" ON "supplier_routes"("prefix");

-- CreateIndex
CREATE INDEX "supplier_rates_supplier_id_idx" ON "supplier_rates"("supplier_id");

-- CreateIndex
CREATE INDEX "supplier_rates_prefix_idx" ON "supplier_rates"("prefix");

-- CreateIndex
CREATE UNIQUE INDEX "supplier_balances_supplier_id_key" ON "supplier_balances"("supplier_id");

-- CreateIndex
CREATE INDEX "supplier_transactions_supplier_id_idx" ON "supplier_transactions"("supplier_id");

-- CreateIndex
CREATE INDEX "supplier_request_logs_supplier_id_idx" ON "supplier_request_logs"("supplier_id");

-- CreateIndex
CREATE INDEX "supplier_request_logs_action_idx" ON "supplier_request_logs"("action");

-- CreateIndex
CREATE INDEX "supplier_response_logs_supplier_id_idx" ON "supplier_response_logs"("supplier_id");

-- CreateIndex
CREATE INDEX "supplier_response_logs_is_success_idx" ON "supplier_response_logs"("is_success");

-- CreateIndex
CREATE UNIQUE INDEX "supplier_dlr_configurations_supplier_id_key" ON "supplier_dlr_configurations"("supplier_id");

-- CreateIndex
CREATE INDEX "supplier_health_logs_supplier_id_idx" ON "supplier_health_logs"("supplier_id");

-- CreateIndex
CREATE INDEX "supplier_health_logs_checked_at_idx" ON "supplier_health_logs"("checked_at");

-- AddForeignKey
ALTER TABLE "supplier_connections" ADD CONSTRAINT "supplier_connections_supplier_id_fkey" FOREIGN KEY ("supplier_id") REFERENCES "suppliers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "supplier_credentials" ADD CONSTRAINT "supplier_credentials_supplier_id_fkey" FOREIGN KEY ("supplier_id") REFERENCES "suppliers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "supplier_api_endpoints" ADD CONSTRAINT "supplier_api_endpoints_supplier_id_fkey" FOREIGN KEY ("supplier_id") REFERENCES "suppliers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "supplier_routes" ADD CONSTRAINT "supplier_routes_supplier_id_fkey" FOREIGN KEY ("supplier_id") REFERENCES "suppliers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "supplier_rates" ADD CONSTRAINT "supplier_rates_supplier_id_fkey" FOREIGN KEY ("supplier_id") REFERENCES "suppliers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "supplier_balances" ADD CONSTRAINT "supplier_balances_supplier_id_fkey" FOREIGN KEY ("supplier_id") REFERENCES "suppliers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "supplier_transactions" ADD CONSTRAINT "supplier_transactions_supplier_id_fkey" FOREIGN KEY ("supplier_id") REFERENCES "suppliers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "supplier_request_logs" ADD CONSTRAINT "supplier_request_logs_supplier_id_fkey" FOREIGN KEY ("supplier_id") REFERENCES "suppliers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "supplier_response_logs" ADD CONSTRAINT "supplier_response_logs_supplier_id_fkey" FOREIGN KEY ("supplier_id") REFERENCES "suppliers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "supplier_response_logs" ADD CONSTRAINT "supplier_response_logs_request_log_id_fkey" FOREIGN KEY ("request_log_id") REFERENCES "supplier_request_logs"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "supplier_dlr_configurations" ADD CONSTRAINT "supplier_dlr_configurations_supplier_id_fkey" FOREIGN KEY ("supplier_id") REFERENCES "suppliers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "supplier_health_logs" ADD CONSTRAINT "supplier_health_logs_supplier_id_fkey" FOREIGN KEY ("supplier_id") REFERENCES "suppliers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

