# Studio chat handoff

Before any real migration application, confirm how the production schema was
built. The existing migration history does not match the Prisma schema on
the pristine Studio baseline; do not assume production matches either.

The owner-to-mapping link is enforced in application code, not by a database
foreign key. Commit 5 must test that missing or inactive mappings fail closed.

## Reviewed identity import

The import reads a person-reviewed JSON array of objects containing only
`clerkUserId`, `managerUserId` (UUID), and `email`. Set `DATABASE_URL`
in the process environment and run:

```text
tsx scripts/import-chat-identities.ts --file <reviewed.json>
tsx scripts/import-chat-identities.ts --file <reviewed.json> --reviewed-by <clerk-user-id> --apply
```

The first command is read-only. The second requires an operator-supplied
reviewer Clerk ID and writes mapping and audit records in one transaction.
The reviewer ID is not independently authenticated by the script. It does
not call Manager or overwrite mappings. Output contains row numbers and
reason codes for unresolved entries, not email addresses or identity values.

## Clerk webhook and reconciliation

`ClerkUserWebhookState` is the ordering and deletion state. The legacy
`ClerkUserTombstone` is redundant; delete writes both tables atomically, and
create/update must reject either tombstone. Remove the legacy table only in a
later cleanup migration with reviewed transfer SQL. The mapping's
`lastEventAt` column is not an ordering or deletion guard.

The existing Manager upsert restores revoked access; see
[the finding](./docs/clerk-manager-upsert-finding.md). Manager calls and
database commits are not atomic, so retries may repeat an upsert. A transient
Manager failure rolls back the state and event record and returns non-2xx for
redelivery. During that pending window an older event can be accepted; a
successful newer retry supersedes it. Deterministic outcomes, including
conflicts, missing Manager IDs and tombstones, advance state and are recorded.
If Clerk exhausts its retries, use the reviewed import for absent mappings and
the required chat-time Clerk checks to detect stale identity. Existing
mappings require review; the import never overwrites them.

Chat-time Clerk reconciliation remains required before enabling chat:
check current owner existence and primary email server-side, compare its
normalized hash, and fail closed on missing users, mismatch, missing hash or
Clerk errors. A roughly 60-second cache can delay detection until it expires.
The Clerk Backend API call and its rate limits must be accounted for; org
membership must also be rechecked at chat time.

## Test environment

After schema changes, `prisma generate` may run online to obtain its engines;
it does not access the database. Use a synthetic `DATABASE_URL` and ensure
that neither a root `.env` nor `DOTENV_CONFIG_PATH` is loaded. Run
type-check, tests and local webhook exercises with the offline blocker enabled,
allowing only the dedicated local PostgreSQL and synthetic service fixtures.
Production webhook processing requires the configured Manager service.
