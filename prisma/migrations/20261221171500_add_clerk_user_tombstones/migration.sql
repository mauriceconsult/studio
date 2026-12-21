BEGIN;

-- AlterTable
ALTER TABLE "ChatIdentityMapping" ADD COLUMN     "lastEventAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "ClerkUserTombstone" (
    "clerkUserId" TEXT NOT NULL,
    "deletedEventAt" TIMESTAMP(3) NOT NULL,
    "recordedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ClerkUserTombstone_pkey" PRIMARY KEY ("clerkUserId")
);

COMMIT;
