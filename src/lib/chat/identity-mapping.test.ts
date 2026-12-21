import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rmdir, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { after } from "node:test";

import { PrismaPg } from "@prisma/adapter-pg";

import { PrismaClient } from "@/generated/prisma/client";
import { hashIdentityEmail, importChatIdentities, readChatIdentity } from "./identity-mapping";

const connectionString = process.env.CHAT_IDENTITY_TEST_DATABASE_URL;
if (!connectionString) throw new Error("CHAT_IDENTITY_TEST_DATABASE_URL is required");
const target = new URL(connectionString);
if (target.hostname !== "127.0.0.1" || target.port !== "54329" || target.pathname !== "/studio_identity_test") {
  throw new Error("Identity tests require the dedicated local disposable database");
}

const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString }) });
after(async () => prisma.$disconnect());

function row() {
  const suffix = randomUUID().replaceAll("-", "");
  return {
    clerkUserId: `user_${suffix}`,
    managerUserId: randomUUID(),
    email: `${suffix}@example.test`,
  };
}

test("hashing uses the same normalized email representation", () => {
  assert.equal(hashIdentityEmail("  EXAMPLE@Example.Test  "), hashIdentityEmail("example@example.test"));
  assert.notEqual(hashIdentityEmail("example@example.test"), hashIdentityEmail("other@example.test"));
});

test("invalid inputs, duplicate rows and missing reviewer are unresolved before writing", async () => {
  const item = row();
  const duplicateClerk = { ...row(), clerkUserId: item.clerkUserId };
  const duplicateManager = { ...row(), managerUserId: item.managerUserId.toUpperCase() };
  const result = await importChatIdentities(prisma, [item, duplicateClerk, duplicateManager, { ...row(), email: "bad" }], {
    apply: true,
  });
  assert.equal(result.status, "unresolved");
  if (result.status !== "unresolved") throw new Error("Expected unresolved import");
  assert.deepEqual(result.issues.map((issue) => issue.reason).sort(), [
    "duplicate_clerk_user",
    "duplicate_manager_user",
    "invalid_email",
    "reviewer_required",
  ]);
  assert.equal(await prisma.chatIdentityMapping.count({ where: { clerkUserId: item.clerkUserId } }), 0);
});

test("dry run is read-only and reviewed apply writes a mapping and email-free audit", async () => {
  const item = row();
  const mixedEmail = `  ${item.email.toUpperCase()}  `;
  const input = [{ ...item, email: mixedEmail }];
  const dryRun = await importChatIdentities(prisma, input, { apply: false });
  assert.deepEqual(dryRun, { status: "ready", count: 1 });
  assert.equal(await prisma.chatIdentityMapping.count({ where: { clerkUserId: item.clerkUserId } }), 0);
  assert.equal(await prisma.chatIdentityAudit.count({ where: { clerkUserId: item.clerkUserId } }), 0);

  const result = await importChatIdentities(prisma, input, { apply: true, reviewedBy: "user_Reviewer1" });
  assert.deepEqual(result, { status: "imported", count: 1 });
  const mapping = await prisma.chatIdentityMapping.findUniqueOrThrow({ where: { clerkUserId: item.clerkUserId } });
  assert.equal(mapping.managerUserId, item.managerUserId);
  assert.equal(mapping.emailHash, createHash("sha256").update(item.email).digest("hex"));
  const audit = await prisma.chatIdentityAudit.findMany({ where: { clerkUserId: item.clerkUserId } });
  assert.equal(audit.length, 1);
  assert.equal(audit[0].actorClerkUserId, "user_Reviewer1");
  assert.equal(audit[0].action, "reviewed_import");
  assert.equal(JSON.stringify(audit).includes(item.email), false);
  assert.deepEqual(await readChatIdentity(prisma, item.clerkUserId), { status: "ok", managerUserId: item.managerUserId });

  const before = mapping.emailHash;
  const repeat = await importChatIdentities(prisma, [{ ...item, email: "changed@example.test" }], {
    apply: true,
    reviewedBy: "user_Reviewer1",
  });
  assert.equal(repeat.status, "unresolved");
  assert.equal((await prisma.chatIdentityMapping.findUniqueOrThrow({ where: { clerkUserId: item.clerkUserId } })).emailHash, before);
  assert.equal(await prisma.chatIdentityAudit.count({ where: { clerkUserId: item.clerkUserId } }), 1);

  const managerConflict = await importChatIdentities(prisma, [{ ...row(), managerUserId: item.managerUserId }], { apply: false });
  assert.equal(managerConflict.status, "unresolved");

  const valid = row();
  const mixed = await importChatIdentities(prisma, [valid, item], { apply: true, reviewedBy: "user_Reviewer1" });
  assert.equal(mixed.status, "unresolved");
  assert.equal(await prisma.chatIdentityMapping.count({ where: { clerkUserId: valid.clerkUserId } }), 0);
  assert.equal(await prisma.chatIdentityAudit.count({ where: { clerkUserId: valid.clerkUserId } }), 0);
});

test("concurrent reviewed imports cannot duplicate a mapping or audit", async () => {
  const item = row();
  const results = await Promise.allSettled([
    importChatIdentities(prisma, [item], { apply: true, reviewedBy: "user_Reviewer1" }),
    importChatIdentities(prisma, [item], { apply: true, reviewedBy: "user_Reviewer2" }),
  ]);
  const imported = results.filter((result) => result.status === "fulfilled" && result.value.status === "imported");
  assert.equal(imported.length, 1);
  assert.equal(await prisma.chatIdentityMapping.count({ where: { clerkUserId: item.clerkUserId } }), 1);
  assert.equal(await prisma.chatIdentityAudit.count({ where: { clerkUserId: item.clerkUserId } }), 1);
});

test("read-only resolver fails closed on missing and needs-review mappings", async () => {
  const item = row();
  assert.deepEqual(await readChatIdentity(prisma, item.clerkUserId), { status: "missing" });
  await importChatIdentities(prisma, [item], { apply: true, reviewedBy: "user_Reviewer1" });
  await prisma.chatIdentityMapping.update({ where: { clerkUserId: item.clerkUserId }, data: { needsReview: true } });
  assert.deepEqual(await readChatIdentity(prisma, item.clerkUserId), { status: "needs_review" });
});

test("audit failure rolls back the mapping", async () => {
  const item = row();
  await prisma.$executeRawUnsafe(`
    CREATE FUNCTION studio_test_fail_identity_audit() RETURNS trigger AS $$
    BEGIN
      IF NEW."actorClerkUserId" = 'user_FailAudit' THEN RAISE EXCEPTION 'synthetic audit failure'; END IF;
      RETURN NEW;
    END;
    $$ LANGUAGE plpgsql
  `);
  try {
    await prisma.$executeRawUnsafe(`
      CREATE TRIGGER studio_test_fail_identity_audit
      BEFORE INSERT ON "ChatIdentityAudit"
      FOR EACH ROW EXECUTE FUNCTION studio_test_fail_identity_audit()
    `);
    try {
      await assert.rejects(importChatIdentities(prisma, [item], { apply: true, reviewedBy: "user_FailAudit" }));
      assert.equal(await prisma.chatIdentityMapping.count({ where: { clerkUserId: item.clerkUserId } }), 0);
      assert.equal(await prisma.chatIdentityAudit.count({ where: { clerkUserId: item.clerkUserId } }), 0);
    } finally {
      await prisma.$executeRawUnsafe('DROP TRIGGER studio_test_fail_identity_audit ON "ChatIdentityAudit"');
    }
  } finally {
    await prisma.$executeRawUnsafe("DROP FUNCTION studio_test_fail_identity_audit()");
  }
});

test("CLI defaults to dry run and reports unresolved rows without identities or email", async () => {
  const item = row();
  const directory = await mkdtemp(path.join(tmpdir(), "studio-chat-identity-test-"));
  const file = path.join(directory, "reviewed.json");
  try {
    await writeFile(file, JSON.stringify([item]), "utf8");
    const args = ["--import", "tsx", "scripts/import-chat-identities.ts", "--file", file];
    const run = (extra: string[]) => spawnSync(process.execPath, [...args, ...extra], {
      cwd: process.cwd(),
      encoding: "utf8",
      env: { ...process.env, DATABASE_URL: connectionString },
    });

    const dryRun = run([]);
    assert.equal(dryRun.status, 0);
    assert.deepEqual(JSON.parse(dryRun.stdout), { status: "ready", count: 1 });
    assert.equal(await prisma.chatIdentityMapping.count({ where: { clerkUserId: item.clerkUserId } }), 0);
    const missingReviewer = run(["--apply"]);
    assert.equal(missingReviewer.status, 1);
    assert.equal(JSON.parse(missingReviewer.stdout).status, "unresolved");
    const apply = run(["--apply", "--reviewed-by", "user_Reviewer1"]);
    assert.equal(apply.status, 0);
    assert.deepEqual(JSON.parse(apply.stdout), { status: "imported", count: 1 });
    const repeat = run([]);
    assert.equal(repeat.status, 1);
    assert.equal(JSON.parse(repeat.stdout).status, "unresolved");
    for (const output of [dryRun.stdout, missingReviewer.stdout, apply.stdout, repeat.stdout]) {
      assert.equal(output.includes(item.clerkUserId), false);
      assert.equal(output.includes(item.managerUserId), false);
      assert.equal(output.includes(item.email), false);
    }
    assert.equal(await readFile(file, "utf8"), JSON.stringify([item]));
  } finally {
    await unlink(file);
    await rmdir(directory);
  }
});
