import { handleClerkWebhook } from "@/lib/chat/clerk-webhook";

export async function POST(request: Request) {
  return handleClerkWebhook(request, process.env.CLERK_WEBHOOK_SECRET, async () => {
    const [{ prisma }, { upsertUser, grantAccess }] = await Promise.all([
      import("@/lib/db"),
      import("@/lib/platform"),
    ]);
    return { prisma, upsertUser, grantAccess };
  });
}
