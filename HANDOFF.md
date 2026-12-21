# Studio chat handoff

Before any real migration application, confirm how the production schema was
built. The existing migration history does not match the Prisma schema on
the pristine Studio baseline; do not assume production matches either.

The owner-to-mapping link is enforced in application code, not by a database
foreign key. Commit 5 must test that missing or inactive mappings fail closed.
