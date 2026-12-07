-- AlterTable
ALTER TABLE "leads" ADD COLUMN     "via_referral" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "referral_signups" ADD COLUMN     "phone" TEXT;

-- CreateIndex
CREATE INDEX "referral_signups_phone_idx" ON "referral_signups"("phone");
