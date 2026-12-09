-- CreateEnum
CREATE TYPE "WorkShift" AS ENUM ('DAY', 'NIGHT');

-- AlterTable
ALTER TABLE "attendance" ADD COLUMN     "check_in_at" TIMESTAMP(3),
ADD COLUMN     "check_in_ip" TEXT,
ADD COLUMN     "check_out_at" TIMESTAMP(3),
ADD COLUMN     "check_out_ip" TEXT,
ADD COLUMN     "corrected_at" TIMESTAMP(3),
ADD COLUMN     "corrected_by_id" UUID,
ADD COLUMN     "shift" "WorkShift";

-- AlterTable
ALTER TABLE "employees" ADD COLUMN     "shift" "WorkShift" NOT NULL DEFAULT 'DAY';

-- Checking in from outside the office becomes a permission; without it a
-- person must be on one of the office addresses the admin has listed.
INSERT INTO permissions (id, key, category, description, created_at, updated_at) VALUES
  (gen_random_uuid(), 'attendance:anywhere', 'attendance', 'Check in and out from anywhere, not only from the office', now(), now())
ON CONFLICT (key) DO UPDATE SET description = EXCLUDED.description, updated_at = now();

UPDATE permissions
SET description = 'Correct the attendance register and set shifts', updated_at = now()
WHERE key = 'attendance:manage';
