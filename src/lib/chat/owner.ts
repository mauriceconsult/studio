import { Prisma, type PrismaClient } from "@/generated/prisma/client";
import type { ChatCaller } from "./access";

export type AssignmentResult = "assigned" | "not_linked" | "forbidden" | "owner_exists" | "service_unavailable";

export async function assignChatOwner(
  caller: ChatCaller,
  prisma: PrismaClient,
  getRole: (orgId: string, userId: string) => Promise<string | null>,
): Promise<AssignmentResult> {
  try {
    if (await getRole(caller.orgId, caller.userId) !== "org:admin") return "forbidden";

    return await prisma.$transaction(async (transaction): Promise<AssignmentResult> => {
      await transaction.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`clerk-user:${caller.userId}`}, 0))`;
      const mappings = await transaction.$queryRaw<{
        managerUserId: string;
        emailHash: string;
        needsReview: boolean;
      }[]>`
        SELECT "managerUserId", "emailHash", "needsReview"
        FROM "ChatIdentityMapping" WHERE "clerkUserId" = ${caller.userId}
        FOR UPDATE
      `;
      const mapping = mappings[0];
      if (!mapping || mapping.needsReview || !mapping.emailHash) return "not_linked";

      const state = await transaction.clerkUserWebhookState.findUnique({ where: { clerkUserId: caller.userId } });
      const tombstone = await transaction.clerkUserTombstone.findUnique({ where: { clerkUserId: caller.userId } });
      if (state?.deletedAt || tombstone) return "not_linked";

      const owner = await transaction.chatBillingOwner.findUnique({ where: { orgId: caller.orgId } });
      if (owner) return owner.clerkUserId === caller.userId ? "assigned" : "owner_exists";

      await transaction.chatBillingOwner.create({ data: { orgId: caller.orgId, clerkUserId: caller.userId } });
      await transaction.chatIdentityAudit.create({
        data: {
          clerkUserId: caller.userId,
          managerUserId: mapping.managerUserId,
          actorClerkUserId: caller.userId,
          action: "owner_self_assignment",
        },
      });
      return "assigned";
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
  } catch (error) {
    console.error("[chat-owner] Assignment failed", error instanceof Error ? error.name : "unknown error");
    return "service_unavailable";
  }
}
