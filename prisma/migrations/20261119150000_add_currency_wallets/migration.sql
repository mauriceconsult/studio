CREATE TYPE "WalletCurrency" AS ENUM ('UGX', 'KES');
CREATE TYPE "WalletProvider" AS ENUM ('MTN', 'MPESA');
CREATE TYPE "WalletTopUpStatus" AS ENUM ('pending', 'successful', 'failed', 'cancelled', 'wrong_pin', 'timeout', 'insufficient_funds', 'review');

ALTER TABLE "MomoTopUp"
    ADD COLUMN "currency" "WalletCurrency" NOT NULL DEFAULT 'UGX',
    ADD COLUMN "provider" "WalletProvider" NOT NULL DEFAULT 'MTN';
UPDATE "MomoTopUp"
SET "phone" = RIGHT(REGEXP_REPLACE("phone", '[^0-9]', '', 'g'), 4);
ALTER TABLE "MomoTopUp" RENAME COLUMN "phone" TO "phoneLast4";

ALTER TABLE "MpesaPayment"
    ADD COLUMN "currency" "WalletCurrency" NOT NULL DEFAULT 'KES',
    ADD COLUMN "provider" "WalletProvider" NOT NULL DEFAULT 'MPESA';
UPDATE "MpesaPayment"
SET "phone" = RIGHT(REGEXP_REPLACE("phone", '[^0-9]', '', 'g'), 4);
ALTER TABLE "MpesaPayment" RENAME COLUMN "phone" TO "phoneLast4";

UPDATE "MpesaSubscription"
SET "phone" = RIGHT(REGEXP_REPLACE("phone", '[^0-9]', '', 'g'), 4);
ALTER TABLE "MpesaSubscription" RENAME COLUMN "phone" TO "phoneLast4";

CREATE TABLE "KesWallet" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "balance" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "KesWallet_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "KesWallet_orgId_key" ON "KesWallet"("orgId");

CREATE TABLE "WalletTopUp" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "currency" "WalletCurrency" NOT NULL,
    "provider" "WalletProvider" NOT NULL,
    "amount" INTEGER NOT NULL,
    "phoneLast4" TEXT NOT NULL,
    "status" "WalletTopUpStatus" NOT NULL DEFAULT 'pending',
    "referenceId" TEXT,
    "checkoutRequestId" TEXT,
    "merchantRequestId" TEXT,
    "resultCode" TEXT,
    "receipt" TEXT,
    "resultDescription" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "WalletTopUp_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "WalletTopUp_referenceId_key" ON "WalletTopUp"("referenceId");
CREATE UNIQUE INDEX "WalletTopUp_checkoutRequestId_key" ON "WalletTopUp"("checkoutRequestId");
CREATE INDEX "WalletTopUp_orgId_createdAt_idx" ON "WalletTopUp"("orgId", "createdAt");
CREATE INDEX "WalletTopUp_status_createdAt_idx" ON "WalletTopUp"("status", "createdAt");

CREATE TABLE "WalletTransaction" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "currency" "WalletCurrency" NOT NULL,
    "amount" INTEGER NOT NULL,
    "kind" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "WalletTransaction_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "WalletTransaction_idempotencyKey_key" ON "WalletTransaction"("idempotencyKey");
CREATE INDEX "WalletTransaction_orgId_currency_createdAt_idx" ON "WalletTransaction"("orgId", "currency", "createdAt");

ALTER TABLE "usage_records"
    ADD COLUMN "chargedKes" INTEGER,
    ADD COLUMN "currency" "WalletCurrency",
    ADD COLUMN "chargedAmount" INTEGER;

ALTER TABLE "image_generations"
    ADD COLUMN "priceKes" INTEGER,
    ADD COLUMN "reservedAmount" INTEGER,
    ADD COLUMN "reservedCurrency" "WalletCurrency";

ALTER TABLE "song_generations"
    ADD COLUMN "priceKes" INTEGER,
    ADD COLUMN "reservedAmount" INTEGER,
    ADD COLUMN "reservedCurrency" "WalletCurrency";

ALTER TABLE "video_clip_generations"
    ADD COLUMN "priceKes" INTEGER,
    ADD COLUMN "reservedAmount" INTEGER,
    ADD COLUMN "reservedCurrency" "WalletCurrency";
