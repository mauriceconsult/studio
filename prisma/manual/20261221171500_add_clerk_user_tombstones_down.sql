-- DATA LOSS: rollback deletes tombstones and webhook event ordering information.
BEGIN;

-- AlterTable
ALTER TABLE "ChatIdentityMapping" DROP COLUMN "lastEventAt";

-- DropTable
DROP TABLE "ClerkUserTombstone";

COMMIT;
