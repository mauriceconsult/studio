import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after } from "node:test";

import { PrismaPg } from "@prisma/adapter-pg";
import { Webhook } from "svix";

import { PrismaClient } from "@/generated/prisma/client";
import { handleClerkWebhook, type ClerkWebhookServices } from "./clerk-webhook";
import { hashIdentityEmail } from "./identity-mapping";

const connectionString = process.env.CHAT_WEBHOOK_TEST_DATABASE_URL;
if (!connectionString) throw new Error("CHAT_WEBHOOK_TEST_DATABASE_URL is required");
const target = new URL(connectionString);
if (
  target.protocol !== "postgresql:" ||
  target.hostname !== "127.0.0.1" ||
  target.port !== "54329" ||
  target.pathname !== "/studio_webhook_state_migration_test"
) {
  throw new Error("Webhook tests require the dedicated local disposable database");
}

const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString }) });
after(async () => prisma.$disconnect());

const signingSecret = `whsec_${Buffer.alloc(32, 3).toString("base64")}`;
const wrongSecret = `whsec_${Buffer.alloc(32, 4).toString("base64")}`;

function fixture() {
  const suffix = randomUUID().replaceAll("-", "");
  const clerkUserId = `user_${suffix}`;
  const email = `${suffix}@example.test`;
  const managerUserId = randomUUID();
  const calls = { upsert: 0, grant: 0 };
  const services: ClerkWebhookServices = {
    prisma,
    upsertUser: async (data) => {
      calls.upsert++;
      return { id: managerUserId, email: data.email, name: data.name, createdAt: "" };
    },
    grantAccess: async () => { calls.grant++; },
  };
  return { clerkUserId, email, managerUserId, calls, services };
}

function userEvent(
  type: "user.created" | "user.updated",
  clerkUserId: string,
  timestamp: number,
  email: string,
) {
  return {
    type,
    timestamp,
    data: {
      id: clerkUserId,
      primary_email_address_id: "email_primary",
      email_addresses: [{ id: "email_primary", email_address: email }],
      first_name: "Synthetic",
      last_name: null,
      image_url: null,
      phone_numbers: [],
    },
  };
}

function signedRequest(eventId: string, body: string, key = signingSecret) {
  const now = new Date();
  return new Request("http://127.0.0.1/api/webhooks/clerk", {
    method: "POST",
    body,
    headers: {
      "svix-id": eventId,
      "svix-timestamp": String(Math.floor(now.getTime() / 1000)),
      "svix-signature": new Webhook(key).sign(eventId, now, body),
    },
  });
}

async function send(
  services: ClerkWebhookServices,
  event: unknown,
  eventId = `msg_${randomUUID().replaceAll("-", "")}`,
) {
  return handleClerkWebhook(
    signedRequest(eventId, JSON.stringify(event)),
    signingSecret,
    async () => services,
  );
}

test("invalid signature is rejected before parsing or loading database services", async () => {
  let loaded = false;
  const response = await handleClerkWebhook(
    signedRequest(`msg_${randomUUID().replaceAll("-", "")}`, "{invalid json", wrongSecret),
    signingSecret,
    async () => {
      loaded = true;
      throw new Error("Services must not be loaded");
    },
  );
  assert.equal(response.status, 401);
  assert.equal(loaded, false);
});

test("concurrent exact duplicates perform the existing sync only once", async () => {
  const f = fixture();
  const event = userEvent("user.created", f.clerkUserId, 1000, f.email.toUpperCase());
  const eventId = `msg_${randomUUID().replaceAll("-", "")}`;
  const responses = await Promise.all([
    send(f.services, event, eventId),
    send(f.services, event, eventId),
  ]);
  assert.deepEqual(responses.map((response) => response.status), [200, 200]);
  assert.equal(f.calls.upsert, 1);
  assert.equal(f.calls.grant, 1);
  const mapping = await prisma.chatIdentityMapping.findUniqueOrThrow({ where: { clerkUserId: f.clerkUserId } });
  assert.equal(mapping.managerUserId, f.managerUserId);
  assert.equal(mapping.emailHash, hashIdentityEmail(f.email));
  assert.equal(await prisma.processedClerkWebhookEvent.count({ where: { eventId } }), 1);
});

test("stale and equal timestamps are ignored; mapping timestamp is not a guard", async () => {
  const f = fixture();
  assert.equal((await send(f.services, userEvent("user.created", f.clerkUserId, 1000, f.email))).status, 200);
  await prisma.chatIdentityMapping.update({
    where: { clerkUserId: f.clerkUserId },
    data: { lastEventAt: new Date(9000) },
  });
  for (const timestamp of [999, 1000]) {
    const response = await send(f.services, userEvent("user.updated", f.clerkUserId, timestamp, "different@example.test"));
    assert.deepEqual(await response.json(), { status: "ignored" });
  }
  assert.equal(f.calls.upsert, 1);
  assert.equal((await send(f.services, userEvent("user.updated", f.clerkUserId, 1001, f.email))).status, 200);
  assert.equal(f.calls.upsert, 2);
  const state = await prisma.clerkUserWebhookState.findUniqueOrThrow({ where: { clerkUserId: f.clerkUserId } });
  assert.equal(state.lastEventAt.getTime(), 1001);
  assert.equal((await prisma.chatIdentityMapping.findUniqueOrThrow({ where: { clerkUserId: f.clerkUserId } })).needsReview, false);
});

test("a newer event without a primary email advances state and blocks an older create", async () => {
  const f = fixture();
  const missing = userEvent("user.updated", f.clerkUserId, 2000, f.email);
  missing.data.email_addresses = [];
  assert.equal((await send(f.services, missing)).status, 400);
  assert.equal((await prisma.clerkUserWebhookState.findUniqueOrThrow({ where: { clerkUserId: f.clerkUserId } })).lastEventAt.getTime(), 2000);
  const older = await send(f.services, userEvent("user.created", f.clerkUserId, 1000, f.email));
  assert.deepEqual(await older.json(), { status: "ignored" });
  assert.equal(f.calls.upsert, 0);
  assert.equal(await prisma.chatIdentityMapping.count({ where: { clerkUserId: f.clerkUserId } }), 0);
});

test("delete wins over a newer update, clears mapping and owners, and blocks late create", async () => {
  const f = fixture();
  await send(f.services, userEvent("user.created", f.clerkUserId, 2000, f.email));
  const orgId = `org_${randomUUID().replaceAll("-", "")}`;
  await prisma.chatBillingOwner.create({ data: { orgId, clerkUserId: f.clerkUserId } });
  const deleted = { type: "user.deleted", timestamp: 1000, data: { id: f.clerkUserId } };
  const eventId = `msg_${randomUUID().replaceAll("-", "")}`;
  assert.equal((await send(f.services, deleted, eventId)).status, 200);
  assert.equal((await send(f.services, deleted, eventId)).status, 200);
  const state = await prisma.clerkUserWebhookState.findUniqueOrThrow({ where: { clerkUserId: f.clerkUserId } });
  assert.equal(state.deletedAt?.getTime(), 1000);
  assert.equal(state.lastEventAt.getTime(), 2000);
  assert.ok(await prisma.clerkUserTombstone.findUnique({ where: { clerkUserId: f.clerkUserId } }));
  assert.equal(await prisma.chatIdentityMapping.count({ where: { clerkUserId: f.clerkUserId } }), 0);
  assert.equal(await prisma.chatBillingOwner.count({ where: { clerkUserId: f.clerkUserId } }), 0);
  const late = await send(f.services, userEvent("user.created", f.clerkUserId, 3000, f.email));
  assert.deepEqual(await late.json(), { status: "ignored" });
  assert.equal(f.calls.upsert, 1);
  assert.equal((await prisma.clerkUserWebhookState.findUniqueOrThrow({ where: { clerkUserId: f.clerkUserId } })).lastEventAt.getTime(), 3000);
});

test("delete racing an in-flight create cannot leave a mapping behind", async () => {
  const f = fixture();
  let release: () => void = () => { throw new Error("Missing release"); };
  let entered: () => void = () => { throw new Error("Missing entered"); };
  const blocked = new Promise<void>((resolve) => { release = resolve; });
  const started = new Promise<void>((resolve) => { entered = resolve; });
  const original = f.services.upsertUser;
  f.services.upsertUser = async (data) => {
    entered();
    await blocked;
    return original(data);
  };
  const create = send(f.services, userEvent("user.created", f.clerkUserId, 1000, f.email));
  await started;
  const deletion = send(f.services, { type: "user.deleted", timestamp: 2000, data: { id: f.clerkUserId } });
  release();
  const responses = await Promise.all([create, deletion]);
  assert.deepEqual(responses.map((response) => response.status), [200, 200]);
  assert.equal(await prisma.chatIdentityMapping.count({ where: { clerkUserId: f.clerkUserId } }), 0);
  assert.ok((await prisma.clerkUserWebhookState.findUniqueOrThrow({ where: { clerkUserId: f.clerkUserId } })).deletedAt);
  assert.ok(await prisma.clerkUserTombstone.findUnique({ where: { clerkUserId: f.clerkUserId } }));
});

test("either a legacy tombstone or a state tombstone prevents create and update", async () => {
  const legacy = fixture();
  await prisma.clerkUserTombstone.create({
    data: { clerkUserId: legacy.clerkUserId, deletedEventAt: new Date(1000) },
  });
  const legacyEventId = `msg_${randomUUID().replaceAll("-", "")}`;
  assert.deepEqual(
    await (await send(legacy.services, userEvent("user.created", legacy.clerkUserId, 2000, legacy.email), legacyEventId)).json(),
    { status: "ignored" },
  );
  assert.equal(legacy.calls.upsert, 0);
  const legacyState = await prisma.clerkUserWebhookState.findUniqueOrThrow({ where: { clerkUserId: legacy.clerkUserId } });
  assert.equal(legacyState.lastEventAt.getTime(), 2000);
  assert.equal(legacyState.deletedAt?.getTime(), 1000);
  assert.equal((await prisma.processedClerkWebhookEvent.findUniqueOrThrow({ where: { eventId: legacyEventId } })).status, "ignored");

  const state = fixture();
  await prisma.clerkUserWebhookState.create({
    data: { clerkUserId: state.clerkUserId, lastEventAt: new Date(1000), deletedAt: new Date(1000) },
  });
  const stateEventId = `msg_${randomUUID().replaceAll("-", "")}`;
  assert.deepEqual(
    await (await send(state.services, userEvent("user.updated", state.clerkUserId, 2000, state.email), stateEventId)).json(),
    { status: "ignored" },
  );
  assert.equal(state.calls.upsert, 0);
  const advancedState = await prisma.clerkUserWebhookState.findUniqueOrThrow({ where: { clerkUserId: state.clerkUserId } });
  assert.equal(advancedState.lastEventAt.getTime(), 2000);
  assert.equal(advancedState.deletedAt?.getTime(), 1000);
  assert.equal((await prisma.processedClerkWebhookEvent.findUniqueOrThrow({ where: { eventId: stateEventId } })).status, "ignored");
});

test("conflicting Manager IDs never relink and mark affected mappings for review", async () => {
  const f = fixture();
  const originalId = randomUUID();
  await prisma.chatIdentityMapping.create({
    data: { clerkUserId: f.clerkUserId, managerUserId: originalId, emailHash: hashIdentityEmail(f.email) },
  });
  const response = await send(f.services, userEvent("user.updated", f.clerkUserId, 2000, f.email));
  assert.deepEqual(await response.json(), { status: "needs_review" });
  const mapping = await prisma.chatIdentityMapping.findUniqueOrThrow({ where: { clerkUserId: f.clerkUserId } });
  assert.equal(mapping.managerUserId, originalId);
  assert.equal(mapping.needsReview, true);

  const other = fixture();
  other.services.upsertUser = async (data) => ({
    id: originalId, email: data.email, name: data.name, createdAt: "",
  });
  const conflictEventId = `msg_${randomUUID().replaceAll("-", "")}`;
  assert.deepEqual(
    await (await send(other.services, userEvent("user.updated", other.clerkUserId, 3000, other.email), conflictEventId)).json(),
    { status: "needs_review" },
  );
  assert.equal((await prisma.processedClerkWebhookEvent.findUniqueOrThrow({ where: { eventId: conflictEventId } })).status, "needs_review");
  assert.equal(await prisma.chatIdentityMapping.count({ where: { clerkUserId: other.clerkUserId } }), 0);
  assert.equal((await prisma.clerkUserWebhookState.findUniqueOrThrow({ where: { clerkUserId: other.clerkUserId } })).lastEventAt.getTime(), 3000);
  assert.deepEqual(
    await (await send(other.services, userEvent("user.created", other.clerkUserId, 2000, other.email))).json(),
    { status: "ignored" },
  );
});

test("email change or missing primary email marks an existing mapping for review", async () => {
  const f = fixture();
  await send(f.services, userEvent("user.created", f.clerkUserId, 1000, f.email));
  const changed = await send(f.services, userEvent("user.updated", f.clerkUserId, 2000, "changed@example.test"));
  assert.deepEqual(await changed.json(), { status: "needs_review" });
  const mapping = await prisma.chatIdentityMapping.findUniqueOrThrow({ where: { clerkUserId: f.clerkUserId } });
  assert.equal(mapping.needsReview, true);
  assert.equal(mapping.emailHash, hashIdentityEmail(f.email));

  const missing = fixture();
  await send(missing.services, userEvent("user.created", missing.clerkUserId, 1000, missing.email));
  const event = userEvent("user.updated", missing.clerkUserId, 2000, missing.email);
  event.data.email_addresses = [];
  assert.equal((await send(missing.services, event)).status, 400);
  assert.equal((await prisma.chatIdentityMapping.findUniqueOrThrow({ where: { clerkUserId: missing.clerkUserId } })).needsReview, true);
});

test("failed Manager call rolls back and the same event can be retried", async () => {
  const f = fixture();
  const original = f.services.upsertUser;
  let attempts = 0;
  f.services.upsertUser = async (data) => {
    if (++attempts === 1) throw new Error("synthetic manager failure");
    return original(data);
  };
  const eventId = `msg_${randomUUID().replaceAll("-", "")}`;
  const event = userEvent("user.updated", f.clerkUserId, 1000, f.email);
  assert.equal((await send(f.services, event, eventId)).status, 500);
  assert.equal(await prisma.clerkUserWebhookState.count({ where: { clerkUserId: f.clerkUserId } }), 0);
  assert.equal(await prisma.processedClerkWebhookEvent.count({ where: { eventId } }), 0);
  assert.equal((await send(f.services, event, eventId)).status, 200);
  assert.equal(await prisma.chatIdentityMapping.count({ where: { clerkUserId: f.clerkUserId } }), 1);
});

test("an older accepted event is superseded when a failed newer event is retried", async () => {
  const f = fixture();
  const original = f.services.upsertUser;
  let attempts = 0;
  f.services.upsertUser = async (data) => {
    if (++attempts === 1) throw new Error("synthetic manager failure");
    return original(data);
  };
  const newerId = `msg_${randomUUID().replaceAll("-", "")}`;
  const newer = userEvent("user.updated", f.clerkUserId, 3000, f.email);
  assert.equal((await send(f.services, newer, newerId)).status, 500);
  assert.equal(await prisma.clerkUserWebhookState.count({ where: { clerkUserId: f.clerkUserId } }), 0);
  assert.equal(await prisma.processedClerkWebhookEvent.count({ where: { eventId: newerId } }), 0);
  assert.equal((await send(f.services, userEvent("user.updated", f.clerkUserId, 2000, f.email))).status, 200);
  assert.equal((await prisma.clerkUserWebhookState.findUniqueOrThrow({ where: { clerkUserId: f.clerkUserId } })).lastEventAt.getTime(), 2000);
  assert.equal((await send(f.services, newer, newerId)).status, 200);
  assert.equal((await prisma.clerkUserWebhookState.findUniqueOrThrow({ where: { clerkUserId: f.clerkUserId } })).lastEventAt.getTime(), 3000);
  assert.equal((await prisma.processedClerkWebhookEvent.findUniqueOrThrow({ where: { eventId: newerId } })).status, "processed");
  assert.equal(attempts, 3);
});

test("missing Manager ID records and advances the event without granting access", async () => {
  const f = fixture();
  const original = f.services.upsertUser;
  f.services.upsertUser = async (data) => {
    const user = await original(data);
    assert.equal(Reflect.deleteProperty(user, "id"), true);
    return user;
  };
  const eventId = `msg_${randomUUID().replaceAll("-", "")}`;
  const event = userEvent("user.created", f.clerkUserId, 3000, f.email);
  assert.equal((await send(f.services, event, eventId)).status, 502);
  assert.equal((await prisma.clerkUserWebhookState.findUniqueOrThrow({ where: { clerkUserId: f.clerkUserId } })).lastEventAt.getTime(), 3000);
  assert.equal((await prisma.processedClerkWebhookEvent.findUniqueOrThrow({ where: { eventId } })).status, "invalid_manager_id");
  assert.equal(await prisma.chatIdentityMapping.count({ where: { clerkUserId: f.clerkUserId } }), 0);
  assert.equal(f.calls.grant, 0);
  assert.equal((await send(f.services, event, eventId)).status, 502);
  assert.equal(f.calls.upsert, 1);
});

test("membership deletion removes only the matching organization owner", async () => {
  const f = fixture();
  const orgId = `org_${randomUUID().replaceAll("-", "")}`;
  const otherOrgId = `org_${randomUUID().replaceAll("-", "")}`;
  await prisma.chatBillingOwner.createMany({
    data: [{ orgId, clerkUserId: f.clerkUserId }, { orgId: otherOrgId, clerkUserId: f.clerkUserId }],
  });
  const event = {
    type: "organizationMembership.deleted",
    timestamp: 1000,
    data: { organization: { id: orgId }, public_user_data: { user_id: f.clerkUserId } },
  };
  assert.equal((await send(f.services, event)).status, 200);
  assert.equal(await prisma.chatBillingOwner.count({ where: { orgId } }), 0);
  assert.equal(await prisma.chatBillingOwner.count({ where: { orgId: otherOrgId } }), 1);
});
