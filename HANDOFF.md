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
