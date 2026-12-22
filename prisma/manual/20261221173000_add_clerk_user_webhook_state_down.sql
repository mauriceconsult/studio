-- DATA LOSS: rollback permanently deletes webhook ordering and deletion state.
BEGIN;

-- DropTable
DROP TABLE "ClerkUserWebhookState";

COMMIT;
