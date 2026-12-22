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

Chat access checks current owner existence and primary email server-side,
compares the normalized hash, and fails closed on missing users, mismatch,
missing hash or Clerk errors. A 60-second cache can delay detection until it
expires. Clerk Backend API calls and their rate limits must be accounted for;
caller and owner membership are rechecked without that cache. The access
endpoint reports local eligibility only: billingChecked is false even for ok.
The chat transport uses runWithChatAccess before any upstream call.
Studio subscription checks explicitly disallow the development test bypass.

Chat is off by default; CHAT_ENABLED=true is required. The server-only
MAXINTEL_PRODUCT_SECRET must be set and nonempty. Never log or expose it.
No wallet bridge or organization-level credit is provided. One owner's
Manager balance is shared across their apps and organizations.

The Maxintel README at 6e994df describes Maxnovate, not Studio. Studio product
registration is on Maxintel branch studio-product-chat at bf5255c; it is
unmerged and undeployed, so live Studio behavior remains unverified. Matching
secrets, deployment and staging verification remain prerequisites.

The future UI must say that chat credit is separate from the Studio wallet
and link to Manager billing. It must use sendChatMessage, which prevents the
same messageId from being resent while its stream is in flight. A reservation_conflict is shown as already being processed and
must never be automatically retried. provider_error is HTTP 502 and retryable
by the user; zero-output reservations are released, while partial output
after abort or error is settled. Preserve Retry-After for rate_limited.
Studio's 20-message, 4,000-character and 96-KiB caps remain stricter than
the Maxintel README's backstop limits.

POST /api/chat accepts only conversationId, messageId and messages. The
server derives the caller and organization from the session and the Manager
ID from the stored owner mapping; it never accepts those identities from the
client. It uses MAXINTEL_API_URL (the same base URL as /platform/generate)
and a separate MAXINTEL_PRODUCT_SECRET, refuses redirects, maps upstream
errors before streaming and passes SSE bytes through. The product secret is
never exposed to the client or logged. Transport failures do not auto-retry.

## Test environment

After schema changes, `prisma generate` may run online to obtain its engines;
it does not access the database. Use a synthetic `DATABASE_URL` and ensure
that neither a root `.env` nor `DOTENV_CONFIG_PATH` is loaded. Run
type-check, tests and local webhook exercises with the offline blocker enabled,
allowing only the dedicated local PostgreSQL and synthetic service fixtures.
Production webhook processing requires the configured Manager service.
