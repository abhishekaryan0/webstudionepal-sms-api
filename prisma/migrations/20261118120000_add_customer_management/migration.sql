-- CreateEnum
CREATE TYPE "CustomerConnectionType" AS ENUM ('HTTP', 'SMPP', 'BOTH');

-- CreateEnum
CREATE TYPE "CustomerAccountStatus" AS ENUM ('ACTIVE', 'INACTIVE', 'SUSPENDED');

-- CreateEnum
CREATE TYPE "CustomerCredentialStatus" AS ENUM ('ACTIVE', 'REVOKED', 'EXPIRED');

-- CreateEnum
CREATE TYPE "MessageStatus" AS ENUM ('ACCEPTED', 'SUBMITTED', 'DELIVERED', 'FAILED', 'UNDELIVERED', 'REJECTED');

-- CreateEnum
CREATE TYPE "WalletTransactionType" AS ENUM ('DEPOSIT', 'SMS_DEDUCTION', 'REFUND', 'CREDIT_ADJUSTMENT');

-- CreateTable
CREATE TABLE "customers" (
    "id" TEXT NOT NULL,
    "customer_code" TEXT NOT NULL,
    "company_name" TEXT,
    "display_name" TEXT NOT NULL,
    "contact_person" TEXT,
    "email" TEXT,
    "phone" TEXT,
    "country" TEXT NOT NULL DEFAULT 'International',
    "billing_currency" TEXT NOT NULL DEFAULT 'USD',
    "connection_type" "CustomerConnectionType" NOT NULL DEFAULT 'HTTP',
    "account_status" "CustomerAccountStatus" NOT NULL DEFAULT 'ACTIVE',
    "credit_limit" DECIMAL(14,4) NOT NULL DEFAULT 0.0,
    "maximum_tps" INTEGER NOT NULL DEFAULT 50,
    "notes" TEXT,
    "metadata" JSONB,
    "created_by_id" TEXT,
    "updated_by_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "customers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "customer_contacts" (
    "id" TEXT NOT NULL,
    "customer_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "email" TEXT,
    "phone" TEXT,
    "role" TEXT,
    "is_primary" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "customer_contacts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "customer_api_credentials" (
    "id" TEXT NOT NULL,
    "customer_id" TEXT NOT NULL,
    "name" TEXT NOT NULL DEFAULT 'Primary HTTP API Key',
    "api_key_id" TEXT NOT NULL,
    "secret_hash" TEXT NOT NULL,
    "secret_prefix" TEXT NOT NULL,
    "status" "CustomerCredentialStatus" NOT NULL DEFAULT 'ACTIVE',
    "expires_at" TIMESTAMP(3),
    "last_used_at" TIMESTAMP(3),
    "revoked_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "customer_api_credentials_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "customer_api_configurations" (
    "id" TEXT NOT NULL,
    "customer_id" TEXT NOT NULL,
    "api_status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "api_version" TEXT NOT NULL DEFAULT 'v1',
    "allowed_permissions" TEXT[] DEFAULT ARRAY['SEND_SMS', 'QUERY_STATUS', 'QUERY_BALANCE', 'QUERY_PROFILE']::TEXT[],
    "maximum_tps" INTEGER NOT NULL DEFAULT 50,
    "rate_limit_per_minute" INTEGER NOT NULL DEFAULT 1200,
    "daily_traffic_limit" BIGINT NOT NULL DEFAULT 0,
    "ip_whitelist_enabled" BOOLEAN NOT NULL DEFAULT false,
    "webhook_url" TEXT,
    "webhook_secret" TEXT,
    "webhook_signing_algorithm" TEXT NOT NULL DEFAULT 'sha256',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "customer_api_configurations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "customer_allowed_ips" (
    "id" TEXT NOT NULL,
    "customer_id" TEXT NOT NULL,
    "ip_address" TEXT NOT NULL,
    "description" TEXT,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "customer_allowed_ips_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "customer_route_permissions" (
    "id" TEXT NOT NULL,
    "customer_id" TEXT NOT NULL,
    "route_name" TEXT NOT NULL,
    "route_prefix" TEXT NOT NULL,
    "is_allowed" BOOLEAN NOT NULL DEFAULT true,
    "priority" INTEGER NOT NULL DEFAULT 1,
    "supplier_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "customer_route_permissions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "customer_destination_permissions" (
    "id" TEXT NOT NULL,
    "customer_id" TEXT NOT NULL,
    "country" TEXT NOT NULL,
    "prefix" TEXT NOT NULL,
    "is_allowed" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "customer_destination_permissions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "customer_rates" (
    "id" TEXT NOT NULL,
    "customer_id" TEXT NOT NULL,
    "country" TEXT NOT NULL,
    "prefix" TEXT NOT NULL,
    "rate" DECIMAL(10,6) NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'USD',
    "effective_from" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "effective_to" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "customer_rates_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "customer_wallets" (
    "id" TEXT NOT NULL,
    "customer_id" TEXT NOT NULL,
    "balance" DECIMAL(14,4) NOT NULL DEFAULT 0.0,
    "currency" TEXT NOT NULL DEFAULT 'USD',
    "reserved_balance" DECIMAL(14,4) NOT NULL DEFAULT 0.0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "customer_wallets_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "customer_wallet_transactions" (
    "id" TEXT NOT NULL,
    "customer_id" TEXT NOT NULL,
    "wallet_id" TEXT NOT NULL,
    "type" "WalletTransactionType" NOT NULL,
    "amount" DECIMAL(14,4) NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'USD',
    "balance_before" DECIMAL(14,4) NOT NULL,
    "balance_after" DECIMAL(14,4) NOT NULL,
    "reference_id" TEXT,
    "description" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "customer_wallet_transactions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "customer_webhooks" (
    "id" TEXT NOT NULL,
    "customer_id" TEXT NOT NULL,
    "url" TEXT NOT NULL,
    "secret" TEXT,
    "event_types" TEXT[] DEFAULT ARRAY['SMS_DELIVERED', 'SMS_FAILED', 'SMS_UNDELIVERED']::TEXT[],
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "failure_count" INTEGER NOT NULL DEFAULT 0,
    "last_success_at" TIMESTAMP(3),
    "last_failure_at" TIMESTAMP(3),
    "last_status_code" INTEGER,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "customer_webhooks_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "customer_api_request_logs" (
    "id" TEXT NOT NULL,
    "customer_id" TEXT NOT NULL,
    "credential_id" TEXT,
    "endpoint" TEXT NOT NULL,
    "method" TEXT NOT NULL,
    "status_code" INTEGER NOT NULL,
    "ip_address" TEXT NOT NULL,
    "latency_ms" INTEGER NOT NULL,
    "message_id" TEXT,
    "payload_summary" JSONB,
    "error_message" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "customer_api_request_logs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "customer_audit_logs" (
    "id" TEXT NOT NULL,
    "customer_id" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "performed_by" TEXT NOT NULL,
    "details" TEXT NOT NULL,
    "ip_address" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "customer_audit_logs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "customer_messages" (
    "id" TEXT NOT NULL,
    "customer_id" TEXT NOT NULL,
    "message_id" TEXT NOT NULL,
    "recipient" TEXT NOT NULL,
    "sender_id" TEXT NOT NULL,
    "content" TEXT NOT NULL,
    "sms_count" INTEGER NOT NULL DEFAULT 1,
    "encoding" TEXT NOT NULL DEFAULT 'GSM',
    "status" "MessageStatus" NOT NULL DEFAULT 'ACCEPTED',
    "rate" DECIMAL(10,6) NOT NULL DEFAULT 0.0,
    "cost" DECIMAL(10,6) NOT NULL DEFAULT 0.0,
    "supplier_id" TEXT,
    "supplier_message_id" TEXT,
    "supplier_status" TEXT,
    "dlr_status" TEXT,
    "dlr_timestamp" TIMESTAMP(3),
    "dlr_payload" JSONB,
    "webhook_sent" BOOLEAN NOT NULL DEFAULT false,
    "webhook_status_code" INTEGER,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "customer_messages_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "customers_customer_code_key" ON "customers"("customer_code");

-- CreateIndex
CREATE INDEX "customers_customer_code_idx" ON "customers"("customer_code");

-- CreateIndex
CREATE INDEX "customers_account_status_idx" ON "customers"("account_status");

-- CreateIndex
CREATE INDEX "customers_connection_type_idx" ON "customers"("connection_type");

-- CreateIndex
CREATE INDEX "customer_contacts_customer_id_idx" ON "customer_contacts"("customer_id");

-- CreateIndex
CREATE UNIQUE INDEX "customer_api_credentials_api_key_id_key" ON "customer_api_credentials"("api_key_id");

-- CreateIndex
CREATE INDEX "customer_api_credentials_customer_id_idx" ON "customer_api_credentials"("customer_id");

-- CreateIndex
CREATE INDEX "customer_api_credentials_api_key_id_idx" ON "customer_api_credentials"("api_key_id");

-- CreateIndex
CREATE INDEX "customer_api_credentials_status_idx" ON "customer_api_credentials"("status");

-- CreateIndex
CREATE UNIQUE INDEX "customer_api_configurations_customer_id_key" ON "customer_api_configurations"("customer_id");

-- CreateIndex
CREATE INDEX "customer_allowed_ips_customer_id_idx" ON "customer_allowed_ips"("customer_id");

-- CreateIndex
CREATE UNIQUE INDEX "customer_allowed_ips_customer_id_ip_address_key" ON "customer_allowed_ips"("customer_id", "ip_address");

-- CreateIndex
CREATE INDEX "customer_route_permissions_customer_id_idx" ON "customer_route_permissions"("customer_id");

-- CreateIndex
CREATE INDEX "customer_destination_permissions_customer_id_idx" ON "customer_destination_permissions"("customer_id");

-- CreateIndex
CREATE UNIQUE INDEX "customer_destination_permissions_customer_id_prefix_key" ON "customer_destination_permissions"("customer_id", "prefix");

-- CreateIndex
CREATE INDEX "customer_rates_customer_id_idx" ON "customer_rates"("customer_id");

-- CreateIndex
CREATE UNIQUE INDEX "customer_rates_customer_id_prefix_key" ON "customer_rates"("customer_id", "prefix");

-- CreateIndex
CREATE UNIQUE INDEX "customer_wallets_customer_id_key" ON "customer_wallets"("customer_id");

-- CreateIndex
CREATE INDEX "customer_wallet_transactions_customer_id_idx" ON "customer_wallet_transactions"("customer_id");

-- CreateIndex
CREATE INDEX "customer_wallet_transactions_wallet_id_idx" ON "customer_wallet_transactions"("wallet_id");

-- CreateIndex
CREATE INDEX "customer_webhooks_customer_id_idx" ON "customer_webhooks"("customer_id");

-- CreateIndex
CREATE INDEX "customer_api_request_logs_customer_id_idx" ON "customer_api_request_logs"("customer_id");

-- CreateIndex
CREATE INDEX "customer_api_request_logs_endpoint_idx" ON "customer_api_request_logs"("endpoint");

-- CreateIndex
CREATE INDEX "customer_api_request_logs_created_at_idx" ON "customer_api_request_logs"("created_at");

-- CreateIndex
CREATE INDEX "customer_audit_logs_customer_id_idx" ON "customer_audit_logs"("customer_id");

-- CreateIndex
CREATE INDEX "customer_audit_logs_action_idx" ON "customer_audit_logs"("action");

-- CreateIndex
CREATE UNIQUE INDEX "customer_messages_message_id_key" ON "customer_messages"("message_id");

-- CreateIndex
CREATE INDEX "customer_messages_customer_id_idx" ON "customer_messages"("customer_id");

-- CreateIndex
CREATE INDEX "customer_messages_message_id_idx" ON "customer_messages"("message_id");

-- CreateIndex
CREATE INDEX "customer_messages_recipient_idx" ON "customer_messages"("recipient");

-- CreateIndex
CREATE INDEX "customer_messages_status_idx" ON "customer_messages"("status");

-- CreateIndex
CREATE INDEX "customer_messages_created_at_idx" ON "customer_messages"("created_at");

-- AddForeignKey
ALTER TABLE "customer_contacts" ADD CONSTRAINT "customer_contacts_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customer_api_credentials" ADD CONSTRAINT "customer_api_credentials_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customer_api_configurations" ADD CONSTRAINT "customer_api_configurations_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customer_allowed_ips" ADD CONSTRAINT "customer_allowed_ips_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customer_route_permissions" ADD CONSTRAINT "customer_route_permissions_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customer_destination_permissions" ADD CONSTRAINT "customer_destination_permissions_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customer_rates" ADD CONSTRAINT "customer_rates_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customer_wallets" ADD CONSTRAINT "customer_wallets_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customer_wallet_transactions" ADD CONSTRAINT "customer_wallet_transactions_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customer_wallet_transactions" ADD CONSTRAINT "customer_wallet_transactions_wallet_id_fkey" FOREIGN KEY ("wallet_id") REFERENCES "customer_wallets"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customer_webhooks" ADD CONSTRAINT "customer_webhooks_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customer_api_request_logs" ADD CONSTRAINT "customer_api_request_logs_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customer_audit_logs" ADD CONSTRAINT "customer_audit_logs_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customer_messages" ADD CONSTRAINT "customer_messages_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

