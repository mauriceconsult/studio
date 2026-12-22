import { clerkClient } from "@clerk/nextjs/server";
import { isClerkAPIResponseError } from "@clerk/nextjs/errors";
import { TRPCError } from "@trpc/server";

import { prisma } from "@/lib/db";
import { assertActiveSubscription } from "@/lib/subscription-guard";
import { createIdentityCache, type AccessServices } from "./access";

export async function getChatMemberRole(orgId: string, userId: string): Promise<string | null> {
  const client = await clerkClient();
  const result = await client.organizations.getOrganizationMembershipList({
    organizationId: orgId,
    userId: [userId],
    limit: 1,
  });
  return result.data.find((item) => item.publicUserData?.userId === userId)?.role ?? null;
}

const getIdentity = createIdentityCache(async (userId) => {
  const client = await clerkClient();
  try {
    const user = await client.users.getUser(userId);
    const email = user.emailAddresses.find((item) => item.id === user.primaryEmailAddressId)?.emailAddress ?? null;
    return { status: "found", email };
  } catch (error) {
    if (isClerkAPIResponseError(error) && error.status === 404) return { status: "missing" };
    throw error;
  }
});

export const chatAccessServices: AccessServices = {
  getRole: getChatMemberRole,
  async getOwner(orgId) {
    const owner = await prisma.chatBillingOwner.findUnique({ where: { orgId } });
    return owner?.clerkUserId ?? null;
  },
  async getMapping(userId) {
    const [mapping, state, tombstone] = await Promise.all([
      prisma.chatIdentityMapping.findUnique({ where: { clerkUserId: userId } }),
      prisma.clerkUserWebhookState.findUnique({ where: { clerkUserId: userId } }),
      prisma.clerkUserTombstone.findUnique({ where: { clerkUserId: userId } }),
    ]);
    return mapping && { ...mapping, deleted: Boolean(state?.deletedAt || tombstone) };
  },
  getIdentity,
  async hasSubscription(orgId) {
    try {
      await assertActiveSubscription(orgId, { allowTestBypass: false });
      return true;
    } catch (error) {
      if (error instanceof TRPCError && error.code === "FORBIDDEN" && error.message === "SUBSCRIPTION_REQUIRED") {
        return false;
      }
      throw error;
    }
  },
};
