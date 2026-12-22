import { getChatSession } from "@/lib/chat/identity-facade";
import { assignChatOwner } from "@/lib/chat/owner";
import { getChatMemberRole } from "@/lib/chat/identity-facade";
import { prisma } from "@/lib/db";

export async function POST(request: Request) {
  const caller = await getChatSession(request);
  if (!caller) return Response.json({ error: "Unauthorized" }, { status: 401, headers: { "Cache-Control": "no-store" } });

  const result = await assignChatOwner(caller, prisma, getChatMemberRole);
  const status = result === "forbidden" ? 403 : result === "owner_exists" ? 409 :
    result === "service_unavailable" ? 503 : result === "not_linked" ? 422 : 200;
  const body = result === "not_linked"
    ? { status: result, message: "You haven't linked a Maxintel account yet." }
    : { status: result };
  return Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
}
