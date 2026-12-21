BEGIN;

-- CreateTable
CREATE TABLE "ChatIdentityMapping" (
    "clerkUserId" TEXT NOT NULL,
    "managerUserId" TEXT NOT NULL,
    "emailHash" TEXT NOT NULL,
    "needsReview" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ChatIdentityMapping_pkey" PRIMARY KEY ("clerkUserId")
);

-- CreateTable
CREATE TABLE "ChatIdentityAudit" (
    "id" TEXT NOT NULL,
    "clerkUserId" TEXT NOT NULL,
    "managerUserId" TEXT,
    "actorClerkUserId" TEXT,
    "action" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ChatIdentityAudit_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProcessedClerkWebhookEvent" (
    "eventId" TEXT NOT NULL,
    "eventType" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'processing',
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "processedAt" TIMESTAMP(3),

    CONSTRAINT "ProcessedClerkWebhookEvent_pkey" PRIMARY KEY ("eventId")
);

-- CreateTable
CREATE TABLE "ChatBillingOwner" (
    "orgId" TEXT NOT NULL,
    "clerkUserId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ChatBillingOwner_pkey" PRIMARY KEY ("orgId")
);

-- CreateIndex
CREATE UNIQUE INDEX "ChatIdentityMapping_managerUserId_key" ON "ChatIdentityMapping"("managerUserId");

-- CreateIndex
CREATE INDEX "ChatIdentityAudit_clerkUserId_createdAt_idx" ON "ChatIdentityAudit"("clerkUserId", "createdAt");

-- CreateIndex
CREATE INDEX "ChatBillingOwner_clerkUserId_idx" ON "ChatBillingOwner"("clerkUserId");

COMMIT;
