-- DATA LOSS: rollback permanently deletes all data in the four Studio chat tables.
BEGIN;

-- DropTable
DROP TABLE "ChatIdentityMapping";

-- DropTable
DROP TABLE "ChatIdentityAudit";

-- DropTable
DROP TABLE "ProcessedClerkWebhookEvent";

-- DropTable
DROP TABLE "ChatBillingOwner";

COMMIT;
