import { TRPCError } from "@trpc/server";

import { prisma } from "@/lib/db";
import { assertActiveSubscription } from "@/lib/subscription-guard";
import { createIdentityCache, type AccessServices } from "./access";
import { getChatMemberRole, getChatOrganizationMetadata, getClerkUserSnapshot } from "./identity-facade";

const getIdentity = createIdentityCache(getClerkUserSnapshot);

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
      await assertActiveSubscription(orgId, { allowTestBypass: false, getOrganizationMetadata: getChatOrganizationMetadata });
      return true;
    } catch (error) {
      if (error instanceof TRPCError && error.code === "FORBIDDEN" && error.message === "SUBSCRIPTION_REQUIRED") {
        return false;
      }
      throw error;
    }
  },
};
