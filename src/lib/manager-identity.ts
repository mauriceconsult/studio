import { clerkClient } from "@clerk/nextjs/server";
import { upsertUser } from "@/lib/platform";

const MANAGER_USER_ID_KEY = "managerUserId";

export async function getManagerUserId(clerkUserId: string): Promise<string> {
  const client = await clerkClient();
  const user = await client.users.getUser(clerkUserId);
  const mappedId = user.privateMetadata[MANAGER_USER_ID_KEY];

  if (typeof mappedId === "string" && mappedId.length > 0) {
    return mappedId;
  }

  const email = user.primaryEmailAddress?.emailAddress;
  if (!email) {
    throw new Error("Cannot map Clerk user without a primary email address");
  }

  const managerUser = await upsertUser({
    email,
    name: [user.firstName, user.lastName].filter(Boolean).join(" ") || email,
    phone: user.primaryPhoneNumber?.phoneNumber,
    avatarUrl: user.imageUrl,
  });

  await client.users.updateUserMetadata(clerkUserId, {
    privateMetadata: {
      ...user.privateMetadata,
      [MANAGER_USER_ID_KEY]: managerUser.id,
    },
  });

  return managerUser.id;
}
