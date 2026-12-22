import { z } from "zod";
import { Webhook } from "svix";

import type { Prisma, PrismaClient } from "@/generated/prisma/client";
import type { grantAccess, upsertUser } from "@/lib/platform";
import { hashIdentityEmail, normalizeIdentityEmail } from "./identity-mapping";

const userId = z.string().min(1).max(255);
const eventTime = z.number().int().min(0).max(8_640_000_000_000_000);
const userData = z.object({
  id: userId,
  primary_email_address_id: z.string().nullable().optional(),
  email_addresses: z.array(z.object({ id: z.string(), email_address: z.string() })).optional(),
  first_name: z.string().nullable().optional(),
  last_name: z.string().nullable().optional(),
  image_url: z.string().nullable().optional(),
  phone_numbers: z.array(z.object({ phone_number: z.string() })).optional(),
});
const eventSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("user.created"), timestamp: eventTime, data: userData }),
  z.object({ type: z.literal("user.updated"), timestamp: eventTime, data: userData }),
  z.object({
    type: z.literal("user.deleted"),
    timestamp: eventTime,
    data: z.object({ id: userId }),
  }),
  z.object({
    type: z.literal("organizationMembership.deleted"),
    timestamp: eventTime,
    data: z.object({
      organization: z.object({ id: z.string().min(1).max(255) }),
      public_user_data: z.object({ user_id: userId }),
    }),
  }),
]);

type ClerkEvent = z.infer<typeof eventSchema>;
type UserEvent = Extract<ClerkEvent, { type: "user.created" | "user.updated" }>;

export type ClerkWebhookServices = {
  prisma: PrismaClient;
  upsertUser: typeof upsertUser;
  grantAccess: typeof grantAccess;
};

type Outcome = "processed" | "ignored" | "needs_review" | "missing_primary_email" | "invalid_manager_id";

function responseFor(outcome: Outcome) {
  if (outcome === "missing_primary_email") {
    return Response.json({ error: "No valid primary email found" }, { status: 400 });
  }
  if (outcome === "invalid_manager_id") {
    return Response.json({ error: "Manager returned an invalid user ID" }, { status: 502 });
  }
  return Response.json({ status: outcome });
}

async function processEvent(
  services: ClerkWebhookServices,
  eventId: string,
  event: ClerkEvent,
): Promise<Outcome> {
  const clerkUserId = event.type === "organizationMembership.deleted"
    ? event.data.public_user_data.user_id
    : event.data.id;
  const timestamp = new Date(event.timestamp);

  return services.prisma.$transaction(async (transaction) => {
    await transaction.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`clerk-event:${eventId}`}, 0))`;
    const processed = await transaction.processedClerkWebhookEvent.findUnique({ where: { eventId } });
    if (processed) {
      if (
        processed.status !== "processed" &&
        processed.status !== "ignored" &&
        processed.status !== "needs_review" &&
        processed.status !== "missing_primary_email" &&
        processed.status !== "invalid_manager_id"
      ) {
        throw new Error("Unexpected processed webhook event status");
      }
      return processed.status;
    }

    await transaction.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`clerk-user:${clerkUserId}`}, 0))`;
    let outcome: Outcome;

    if (event.type === "organizationMembership.deleted") {
      await transaction.chatBillingOwner.deleteMany({
        where: { orgId: event.data.organization.id, clerkUserId },
      });
      outcome = "processed";
    } else if (event.type === "user.deleted") {
      const state = await transaction.clerkUserWebhookState.findUnique({ where: { clerkUserId } });
      const lastEventAt = state && state.lastEventAt.getTime() > timestamp.getTime() ? state.lastEventAt : timestamp;
      await transaction.clerkUserWebhookState.upsert({
        where: { clerkUserId },
        create: { clerkUserId, lastEventAt, deletedAt: timestamp },
        update: { lastEventAt, deletedAt: state?.deletedAt ?? timestamp },
      });
      await transaction.clerkUserTombstone.upsert({
        where: { clerkUserId },
        create: { clerkUserId, deletedEventAt: timestamp },
        update: {},
      });
      await transaction.chatBillingOwner.deleteMany({ where: { clerkUserId } });
      await transaction.chatIdentityMapping.deleteMany({ where: { clerkUserId } });
      outcome = "processed";
    } else {
      const state = await transaction.clerkUserWebhookState.findUnique({ where: { clerkUserId } });
      const legacyTombstone = await transaction.clerkUserTombstone.findUnique({ where: { clerkUserId } });
      // ChatIdentityMapping.lastEventAt is not an ordering or deletion guard.
      if (state?.deletedAt || legacyTombstone) {
        const deletedAt = state?.deletedAt ?? legacyTombstone?.deletedEventAt;
        if (!deletedAt) throw new Error("Missing deletion timestamp");
        const lastEventAt = new Date(Math.max(
          state?.lastEventAt.getTime() ?? 0,
          deletedAt.getTime(),
          timestamp.getTime(),
        ));
        if (!state) {
          await transaction.clerkUserWebhookState.create({
            data: { clerkUserId, lastEventAt, deletedAt },
          });
        } else if (!state.deletedAt || lastEventAt.getTime() > state.lastEventAt.getTime()) {
          await transaction.clerkUserWebhookState.update({
            where: { clerkUserId },
            data: { lastEventAt, deletedAt },
          });
        }
        outcome = "ignored";
      } else if (state && state.lastEventAt.getTime() >= timestamp.getTime()) {
        outcome = "ignored";
      } else {
        await transaction.clerkUserWebhookState.upsert({
          where: { clerkUserId },
          create: { clerkUserId, lastEventAt: timestamp },
          update: { lastEventAt: timestamp },
        });
        const mapping = await transaction.chatIdentityMapping.findUnique({ where: { clerkUserId } });
        const email = event.data.email_addresses?.find(
          (item) => item.id === event.data.primary_email_address_id,
        )?.email_address;
        if (!email || !z.email().safeParse(normalizeIdentityEmail(email)).success) {
          if (mapping) {
            await transaction.chatIdentityMapping.update({
              where: { clerkUserId },
              data: { needsReview: true },
            });
          }
          outcome = "missing_primary_email";
        } else {
          outcome = await syncUser(services, transaction, event, email, mapping);
        }
      }
    }

    await transaction.processedClerkWebhookEvent.create({
      data: { eventId, eventType: event.type, status: outcome, processedAt: new Date() },
    });
    return outcome;
  }, { timeout: 30_000 });
}

async function syncUser(
  services: ClerkWebhookServices,
  transaction: Prisma.TransactionClient,
  event: UserEvent,
  email: string,
  mapping: { clerkUserId: string; managerUserId: string; emailHash: string; needsReview: boolean } | null,
): Promise<Outcome> {
  const name = [event.data.first_name, event.data.last_name].filter(Boolean).join(" ") || email;
  // Transient failures roll back state; older events may be accepted until retry.
  // Deterministic outcomes are recorded; exhausted retries need import and chat-time checks.
  // The existing Manager upsert restores revoked access; do not extend its use.
  const platformUser = await services.upsertUser({
    email,
    name,
    phone: event.data.phone_numbers?.[0]?.phone_number ?? undefined,
    avatarUrl: event.data.image_url ?? undefined,
  });
  const managerId = z.uuid().safeParse(platformUser?.id);
  if (!managerId.success) {
    if (mapping) {
      await transaction.chatIdentityMapping.update({
        where: { clerkUserId: mapping.clerkUserId },
        data: { needsReview: true },
      });
    }
    return "invalid_manager_id";
  }
  if (event.type === "user.created") {
    await services.grantAccess(platformUser.id, "studio", "creator");
  }

  const managerUserId = managerId.data.toLowerCase();
  const otherMapping = await transaction.chatIdentityMapping.findUnique({ where: { managerUserId } });
  const conflict = (mapping && mapping.managerUserId !== managerUserId) ||
    (otherMapping && otherMapping.clerkUserId !== event.data.id);
  if (conflict) {
    const ids = [mapping?.clerkUserId, otherMapping?.clerkUserId].filter(
      (id): id is string => id !== undefined,
    );
    await transaction.chatIdentityMapping.updateMany({
      where: { clerkUserId: { in: ids } },
      data: { needsReview: true },
    });
    return "needs_review";
  }

  const emailHash = hashIdentityEmail(email);
  if (mapping) {
    if (!mapping.emailHash || mapping.emailHash !== emailHash) {
      await transaction.chatIdentityMapping.update({
        where: { clerkUserId: mapping.clerkUserId },
        data: { needsReview: true },
      });
      return "needs_review";
    }
    return mapping.needsReview ? "needs_review" : "processed";
  }
  await transaction.chatIdentityMapping.create({
    data: { clerkUserId: event.data.id, managerUserId, emailHash },
  });
  return "processed";
}

export async function handleClerkWebhook(
  request: Request,
  secret: string | undefined,
  loadServices: () => Promise<ClerkWebhookServices>,
): Promise<Response> {
  if (!secret) return Response.json({ error: "CLERK_WEBHOOK_SECRET not set" }, { status: 500 });
  const eventId = request.headers.get("svix-id");
  const svixTimestamp = request.headers.get("svix-timestamp");
  const signature = request.headers.get("svix-signature");
  if (!eventId || !svixTimestamp || !signature) {
    return Response.json({ error: "Missing svix headers" }, { status: 400 });
  }
  const rawBody = await request.text();
  let verified: unknown;
  try {
    verified = new Webhook(secret).verify(rawBody, {
      "svix-id": eventId,
      "svix-timestamp": svixTimestamp,
      "svix-signature": signature,
    });
  } catch {
    return Response.json({ error: "Invalid webhook signature or payload" }, { status: 401 });
  }

  const envelope = z.object({ type: z.string() }).safeParse(verified);
  if (!envelope.success) return Response.json({ error: "Invalid webhook event" }, { status: 400 });
  if (!["user.created", "user.updated", "user.deleted", "organizationMembership.deleted"].includes(envelope.data.type)) {
    return Response.json({ status: "ignored" });
  }
  const parsed = eventSchema.safeParse(verified);
  if (!parsed.success) return Response.json({ error: "Invalid webhook event" }, { status: 400 });
  try {
    const services = await loadServices();
    return responseFor(await processEvent(services, eventId, parsed.data));
  } catch (error) {
    console.error("[clerk-webhook] Processing failed", error instanceof Error ? error.name : "unknown error");
    return Response.json({ error: "Failed to process webhook" }, { status: 500 });
  }
}
