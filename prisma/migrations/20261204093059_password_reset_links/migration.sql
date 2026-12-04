-- CreateEnum
CREATE TYPE "InvitationPurpose" AS ENUM ('INVITE', 'PASSWORD_RESET');

-- AlterTable
ALTER TABLE "user_invitations" ADD COLUMN     "purpose" "InvitationPurpose" NOT NULL DEFAULT 'INVITE';
