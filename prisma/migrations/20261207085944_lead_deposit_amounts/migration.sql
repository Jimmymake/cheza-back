-- CreateTable
CREATE TABLE "lead_deposits" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "lead_id" UUID NOT NULL,
    "platform_transaction_id" TEXT NOT NULL,
    "amount" DECIMAL(14,2) NOT NULL,
    "occurred_at" TIMESTAMP(3) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "lead_deposits_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "lead_deposits_organization_id_occurred_at_idx" ON "lead_deposits"("organization_id", "occurred_at");

-- CreateIndex
CREATE UNIQUE INDEX "lead_deposits_lead_id_platform_transaction_id_key" ON "lead_deposits"("lead_id", "platform_transaction_id");

-- AddForeignKey
ALTER TABLE "lead_deposits" ADD CONSTRAINT "lead_deposits_lead_id_fkey" FOREIGN KEY ("lead_id") REFERENCES "leads"("id") ON DELETE CASCADE ON UPDATE CASCADE;
