-- DropIndex
DROP INDEX "referral_links_organization_id_user_id_key";

-- CreateIndex
CREATE INDEX "referral_links_organization_id_user_id_idx" ON "referral_links"("organization_id", "user_id");
