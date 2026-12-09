-- CreateEnum
CREATE TYPE "LeadCreditKind" AS ENUM ('REGISTRATION', 'DEPOSIT');

-- AlterTable
ALTER TABLE "leads" ADD COLUMN     "left_acquisition" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "owner_id" UUID,
ADD COLUMN     "owner_since" TIMESTAMP(3),
ADD COLUMN     "owner_team" "LeadCategory";

-- CreateTable
CREATE TABLE "lead_credits" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "team" "LeadCategory" NOT NULL,
    "kind" "LeadCreditKind" NOT NULL,
    "key" TEXT NOT NULL,
    "lead_id" UUID NOT NULL,
    "amount" DECIMAL(14,2),
    "occurred_at" TIMESTAMP(3) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "lead_credits_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "telemarketer_teams" (
    "organization_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "team" "LeadCategory" NOT NULL,
    "since" TIMESTAMP(3) NOT NULL,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "telemarketer_teams_pkey" PRIMARY KEY ("organization_id","user_id")
);

-- CreateIndex
CREATE INDEX "lead_credits_organization_id_user_id_occurred_at_idx" ON "lead_credits"("organization_id", "user_id", "occurred_at");

-- CreateIndex
CREATE INDEX "lead_credits_lead_id_idx" ON "lead_credits"("lead_id");

-- CreateIndex
CREATE UNIQUE INDEX "lead_credits_organization_id_kind_key_key" ON "lead_credits"("organization_id", "kind", "key");

-- CreateIndex
CREATE INDEX "leads_organization_id_owner_id_idx" ON "leads"("organization_id", "owner_id");

-- AddForeignKey
ALTER TABLE "lead_credits" ADD CONSTRAINT "lead_credits_lead_id_fkey" FOREIGN KEY ("lead_id") REFERENCES "leads"("id") ON DELETE CASCADE ON UPDATE CASCADE;
