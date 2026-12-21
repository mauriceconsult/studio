import { auth, clerkClient } from "@clerk/nextjs/server";
import { TRPCError } from "@trpc/server";
import { chat } from "@/lib/ai/providers/maxintel";
import { getOrganizationChatContext } from "@/lib/chat/context";
import { createChatHandler } from "@/lib/chat/handler";
import { checkChatRateLimit } from "@/lib/chat/rate-limit";
import { getManagerUserId } from "@/lib/manager-identity";
import { assertActiveSubscription } from "@/lib/subscription-guard";

const handleChatRequest = createChatHandler({
  getAuth: async () => {
    const { userId, orgId } = await auth();
    return { userId, orgId: orgId ?? null };
  },
  isOrganizationMember: async (userId, orgId) => {
    const client = await clerkClient();
    const memberships = await client.organizations.getOrganizationMembershipList({
      organizationId: orgId,
      userId: [userId],
      limit: 1,
    });
    return memberships.data.length > 0;
  },
  isSubscribed: async (orgId) => {
    try {
      await assertActiveSubscription(orgId);
      return true;
    } catch (error) {
      if (
        error instanceof TRPCError &&
        error.code === "FORBIDDEN" &&
        error.message === "SUBSCRIPTION_REQUIRED"
      ) {
        return false;
      }
      throw error;
    }
  },
  getManagerUserId,
  getOrganizationContext: getOrganizationChatContext,
  sendToMaxintel: chat,
  checkRateLimit: checkChatRateLimit,
});

export const POST = handleChatRequest;
