-- CreateEnum
CREATE TYPE "ReferralTransactionType" AS ENUM ('DEPOSIT', 'WITHDRAWAL');

-- CreateTable
CREATE TABLE "referral_links" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "signups_synced_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "referral_links_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "referral_signups" (
    "id" UUID NOT NULL,
    "link_id" UUID NOT NULL,
    "platform_user_id" TEXT NOT NULL,
    "registered_at" TIMESTAMP(3) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "referral_signups_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "referral_transactions" (
    "id" UUID NOT NULL,
    "signup_id" UUID NOT NULL,
    "platform_transaction_id" TEXT NOT NULL,
    "type" "ReferralTransactionType" NOT NULL,
    "amount" DECIMAL(14,2) NOT NULL,
    "occurred_at" TIMESTAMP(3) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "referral_transactions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "referral_links_organization_id_user_id_key" ON "referral_links"("organization_id", "user_id");

-- CreateIndex
CREATE UNIQUE INDEX "referral_links_organization_id_code_key" ON "referral_links"("organization_id", "code");

-- CreateIndex
CREATE INDEX "referral_signups_platform_user_id_idx" ON "referral_signups"("platform_user_id");

-- CreateIndex
CREATE UNIQUE INDEX "referral_signups_link_id_platform_user_id_key" ON "referral_signups"("link_id", "platform_user_id");

-- CreateIndex
CREATE UNIQUE INDEX "referral_transactions_signup_id_platform_transaction_id_key" ON "referral_transactions"("signup_id", "platform_transaction_id");

-- AddForeignKey
ALTER TABLE "referral_links" ADD CONSTRAINT "referral_links_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "referral_links" ADD CONSTRAINT "referral_links_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "referral_signups" ADD CONSTRAINT "referral_signups_link_id_fkey" FOREIGN KEY ("link_id") REFERENCES "referral_links"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "referral_transactions" ADD CONSTRAINT "referral_transactions_signup_id_fkey" FOREIGN KEY ("signup_id") REFERENCES "referral_signups"("id") ON DELETE CASCADE ON UPDATE CASCADE;
