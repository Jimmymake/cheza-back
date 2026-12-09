-- CreateEnum
CREATE TYPE "LeadCategory" AS ENUM ('ACQUISITION', 'CONVERSION', 'RETENTION', 'ACTIVE');

-- AlterTable
ALTER TABLE "leads" ADD COLUMN     "category" "LeadCategory" NOT NULL DEFAULT 'ACQUISITION',
ADD COLUMN     "category_pinned" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "last_deposit_at" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "player_deposits" (
    "phone_hash" TEXT NOT NULL,
    "last_deposit_at" TIMESTAMP(3) NOT NULL,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "player_deposits_pkey" PRIMARY KEY ("phone_hash")
);

-- CreateIndex
CREATE INDEX "leads_organization_id_category_assigned_to_id_idx" ON "leads"("organization_id", "category", "assigned_to_id");

-- The three telemarketing teams, as sub-departments of Telemarketers, for
-- every company that already exists. Only adds.
INSERT INTO departments (id, "organizationId", name, parent_id, is_active, created_at, updated_at)
SELECT gen_random_uuid(), parent."organizationId", team.name, parent.id, true, now(), now()
FROM departments parent
CROSS JOIN (VALUES ('Acquisition'), ('Conversion'), ('Retention')) AS team(name)
WHERE lower(parent.name) = 'telemarketers'
ON CONFLICT ("organizationId", name) DO NOTHING;

-- A designation for each team, so placing a person is one choice.
INSERT INTO designations (id, organization_id, name, description, department_id, is_active, created_at, updated_at)
SELECT gen_random_uuid(), d."organizationId", d.name || ' Telemarketer',
       CASE d.name
         WHEN 'Acquisition' THEN 'Calls new numbers and gets them to register'
         WHEN 'Conversion' THEN 'Calls registered players and gets their first deposit'
         ELSE 'Calls players who stopped depositing and brings them back'
       END,
       d.id, true, now(), now()
FROM departments d
JOIN departments parent ON parent.id = d.parent_id AND lower(parent.name) = 'telemarketers'
WHERE d.name IN ('Acquisition', 'Conversion', 'Retention')
ON CONFLICT (organization_id, name) DO NOTHING;

-- Numbers already uploaded get a first category from what is known today.
-- A deposit that was recorded counts as the last deposit until the full
-- history has been read; the regular check refines it from there.
UPDATE leads SET last_deposit_at = deposited_at WHERE deposited_at IS NOT NULL;
UPDATE leads SET category = CASE
    WHEN registered_at IS NULL THEN 'ACQUISITION'
    WHEN last_deposit_at IS NULL THEN 'CONVERSION'
    WHEN last_deposit_at < now() - interval '14 days' THEN 'RETENTION'
    ELSE 'ACTIVE'
  END::"LeadCategory";
