-- AlterTable
ALTER TABLE "leads" ADD COLUMN     "left_acquisition_at" TIMESTAMP(3);

-- Numbers that had already moved on: the closest date known is their last change.
UPDATE "leads" SET "left_acquisition_at" = "updated_at"
WHERE "left_acquisition" = true AND "left_acquisition_at" IS NULL;
