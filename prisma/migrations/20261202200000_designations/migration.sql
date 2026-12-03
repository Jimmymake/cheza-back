-- AlterTable
ALTER TABLE "employees" ADD COLUMN     "designation_id" UUID;

-- CreateTable
CREATE TABLE "designations" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "designations_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "designations_organization_id_name_key" ON "designations"("organization_id", "name");

-- CreateIndex
CREATE INDEX "employees_designation_id_idx" ON "employees"("designation_id");

-- AddForeignKey
ALTER TABLE "designations" ADD CONSTRAINT "designations_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "employees" ADD CONSTRAINT "employees_designation_id_fkey" FOREIGN KEY ("designation_id") REFERENCES "designations"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- Backfill: turn the job titles already typed on employees into designations
-- (one per organization, ignoring case and surrounding spaces) and link them.
INSERT INTO "designations" ("id", "organization_id", "name", "updated_at")
SELECT gen_random_uuid(), "organizationId", MIN(BTRIM("job_title")), CURRENT_TIMESTAMP
FROM "employees"
WHERE "deleted_at" IS NULL
  AND "job_title" IS NOT NULL
  AND BTRIM("job_title") <> ''
GROUP BY "organizationId", LOWER(BTRIM("job_title"));

UPDATE "employees" AS e
SET "designation_id" = d."id", "job_title" = d."name"
FROM "designations" AS d
WHERE d."organization_id" = e."organizationId"
  AND LOWER(BTRIM(e."job_title")) = LOWER(d."name");
