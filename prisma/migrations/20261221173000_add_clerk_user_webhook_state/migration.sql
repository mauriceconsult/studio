BEGIN;

-- CreateTable
CREATE TABLE "ClerkUserWebhookState" (
    "clerkUserId" TEXT NOT NULL,
    "lastEventAt" TIMESTAMP(3) NOT NULL,
    "deletedAt" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ClerkUserWebhookState_pkey" PRIMARY KEY ("clerkUserId")
);

COMMIT;
