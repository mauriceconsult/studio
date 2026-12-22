import { auth, clerkClient } from "@clerk/nextjs/server";
import { isClerkAPIResponseError } from "@clerk/nextjs/errors";
import type { IdentityStatus } from "./access";

export async function getChatSession(request?: Request) {
  if (request?.signal.aborted) return null;
  const { userId, orgId } = await auth();
  if (!userId || !orgId) return null;
  return { userId, orgId, platformUserId: userId };
}

export async function getChatMemberRole(orgId: string, userId: string): Promise<string | null> {
  const client = await clerkClient();
  const result = await client.organizations.getOrganizationMembershipList({
    organizationId: orgId,
    userId: [userId],
    limit: 1,
  });
  return result.data.find((item) => item.publicUserData?.userId === userId)?.role ?? null;
}

export async function isOrgMember(orgId: string, userId: string): Promise<boolean> {
  return Boolean(await getChatMemberRole(orgId, userId));
}

export async function getClerkUserSnapshot(userId: string): Promise<IdentityStatus> {
  const client = await clerkClient();
  try {
    const user = await client.users.getUser(userId);
    const email = user.emailAddresses.find((item) => item.id === user.primaryEmailAddressId)?.emailAddress ?? null;
    return { status: "found", email };
  } catch (error) {
    if (isClerkAPIResponseError(error) && error.status === 404) return { status: "missing" };
    throw error;
  }
}

export async function getChatOrganizationMetadata(orgId: string) {
  const client = await clerkClient();
  const org = await client.organizations.getOrganization({ organizationId: orgId });
  return org.publicMetadata;
}
