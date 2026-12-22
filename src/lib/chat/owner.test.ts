import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after } from "node:test";

import { PrismaPg } from "@prisma/adapter-pg";
import { Webhook } from "svix";
import { PrismaClient } from "@/generated/prisma/client";
import { checkChatAccess, type AccessServices } from "./access";
import { handleClerkWebhook, type ClerkWebhookServices } from "./clerk-webhook";
import { hashIdentityEmail } from "./identity-mapping";
import { assignChatOwner } from "./owner";

const connectionString = process.env.CHAT_WEBHOOK_TEST_DATABASE_URL;
if (!connectionString) throw new Error("CHAT_WEBHOOK_TEST_DATABASE_URL is required");
const target = new URL(connectionString);
if (
  target.protocol !== "postgresql:" ||
  target.hostname !== "127.0.0.1" ||
  target.port !== "54329" ||
  target.pathname !== "/studio_webhook_state_migration_test"
) {
  throw new Error("Owner tests require the dedicated local disposable database");
}

const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString }) });
after(async () => prisma.$disconnect());
const signingSecret = `whsec_${Buffer.alloc(32, 7).toString("base64")}`;
const admin = async () => "org:admin";

function fixture() {
  const suffix = randomUUID().replaceAll("-", "");
  const userId = `user_${suffix}`;
  const orgId = `org_${suffix}`;
  const email = `${suffix}@example.test`;
  const managerUserId = randomUUID();
  return { caller: { userId, orgId }, email, managerUserId };
}

async function addMapping(f: ReturnType<typeof fixture>, needsReview = false) {
  await prisma.chatIdentityMapping.create({
    data: {
      clerkUserId: f.caller.userId,
      managerUserId: f.managerUserId,
      emailHash: hashIdentityEmail(f.email),
      needsReview,
    },
  });
}

async function sendWebhook(f: ReturnType<typeof fixture>, deleted: boolean) {
  const event = deleted
    ? { type: "user.deleted", timestamp: 2000, data: { id: f.caller.userId } }
    : {
      type: "user.updated",
      timestamp: 2000,
      data: {
        id: f.caller.userId,
        primary_email_address_id: "primary",
        email_addresses: [{ id: "primary", email_address: "changed@example.test" }],
      },
    };
  const body = JSON.stringify(event);
  const eventId = `msg_${randomUUID().replaceAll("-", "")}`;
  const now = new Date();
  const request = new Request("http://127.0.0.1/api/webhooks/clerk", {
    method: "POST",
    body,
    headers: {
      "svix-id": eventId,
      "svix-timestamp": String(Math.floor(now.getTime() / 1000)),
      "svix-signature": new Webhook(signingSecret).sign(eventId, now, body),
    },
  });
  const services: ClerkWebhookServices = {
    prisma,
    upsertUser: async (data) => ({ id: f.managerUserId, email: data.email, name: data.name, createdAt: "" }),
    grantAccess: async () => { throw new Error("No grant expected"); },
  };
  return handleClerkWebhook(request, signingSecret, async () => services);
}

test("admin self-assignment requires an active mapping and writes owner and email-free audit", async () => {
  const f = fixture();
  assert.equal(await assignChatOwner(f.caller, prisma, async () => "org:member"), "forbidden");
  assert.equal(await assignChatOwner(f.caller, prisma, admin), "not_linked");
  await addMapping(f);
  const before = await prisma.chatIdentityMapping.findUniqueOrThrow({ where: { clerkUserId: f.caller.userId } });
  assert.equal(await assignChatOwner(f.caller, prisma, admin), "assigned");
  assert.equal(await assignChatOwner(f.caller, prisma, admin), "assigned");
  const afterMapping = await prisma.chatIdentityMapping.findUniqueOrThrow({ where: { clerkUserId: f.caller.userId } });
  assert.deepEqual(afterMapping, before);
  const owner = await prisma.chatBillingOwner.findUniqueOrThrow({ where: { orgId: f.caller.orgId } });
  assert.equal(owner.clerkUserId, f.caller.userId);
  const audits = await prisma.chatIdentityAudit.findMany({ where: { clerkUserId: f.caller.userId } });
  assert.equal(audits.length, 1);
  assert.equal(audits[0].action, "owner_self_assignment");
  assert.equal(audits[0].actorClerkUserId, f.caller.userId);
  assert.equal(JSON.stringify(audits).includes(f.email), false);
});

test("needs-review and both tombstones block assignment", async () => {
  for (const kind of ["needs_review", "state", "legacy"] as const) {
    const f = fixture();
    await addMapping(f, kind === "needs_review");
    if (kind === "state") {
      await prisma.clerkUserWebhookState.create({
        data: { clerkUserId: f.caller.userId, lastEventAt: new Date(1000), deletedAt: new Date(1000) },
      });
    }
    if (kind === "legacy") {
      await prisma.clerkUserTombstone.create({
        data: { clerkUserId: f.caller.userId, deletedEventAt: new Date(1000) },
      });
    }
    assert.equal(await assignChatOwner(f.caller, prisma, admin), "not_linked");
    assert.equal(await prisma.chatBillingOwner.count({ where: { orgId: f.caller.orgId } }), 0);
    assert.equal(await prisma.chatIdentityAudit.count({ where: { clerkUserId: f.caller.userId } }), 0);
  }
});

test("self-assignment never transfers an existing owner", async () => {
  const f = fixture();
  await addMapping(f);
  await prisma.chatBillingOwner.create({ data: { orgId: f.caller.orgId, clerkUserId: "user_Preexisting" } });
  assert.equal(await assignChatOwner(f.caller, prisma, admin), "owner_exists");
  assert.equal((await prisma.chatBillingOwner.findUniqueOrThrow({ where: { orgId: f.caller.orgId } })).clerkUserId, "user_Preexisting");
  assert.equal(await prisma.chatIdentityAudit.count({ where: { clerkUserId: f.caller.userId } }), 0);
});

test("assignment racing a review or deletion cannot leave an eligible owner", async () => {
  for (const deleted of [false, true]) {
    const f = fixture();
    await addMapping(f);
    const [assignment, response] = await Promise.all([
      assignChatOwner(f.caller, prisma, admin),
      sendWebhook(f, deleted),
    ]);
    assert.ok(["assigned", "not_linked", "service_unavailable"].includes(assignment));
    assert.equal(response.status, 200);
    const owner = await prisma.chatBillingOwner.findUnique({ where: { orgId: f.caller.orgId } });
    if (!owner) continue;

    const services: AccessServices = {
      getRole: async () => "org:admin",
      getOwner: async () => owner.clerkUserId,
      getMapping: async (userId) => {
        const [mapping, state, tombstone] = await Promise.all([
          prisma.chatIdentityMapping.findUnique({ where: { clerkUserId: userId } }),
          prisma.clerkUserWebhookState.findUnique({ where: { clerkUserId: userId } }),
          prisma.clerkUserTombstone.findUnique({ where: { clerkUserId: userId } }),
        ]);
        return mapping && { ...mapping, deleted: Boolean(state?.deletedAt || tombstone) };
      },
      getIdentity: async () => ({ status: "found", email: f.email }),
      hasSubscription: async () => true,
    };
    const result = await checkChatAccess(f.caller, services, { enabled: true, configured: true });
    assert.equal(result.access, "owner_not_found");
  }
});
