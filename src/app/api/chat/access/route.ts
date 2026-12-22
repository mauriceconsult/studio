import { getChatSession } from "@/lib/chat/identity-facade";
import { checkChatAccess, publicChatAccess, readChatConfig } from "@/lib/chat/access";

export async function GET(request: Request) {
  const caller = await getChatSession(request);
  if (!caller) return Response.json({ error: "Unauthorized" }, { status: 401, headers: { "Cache-Control": "no-store" } });

  const { enabled, configured } = readChatConfig({
    CHAT_ENABLED: process.env.CHAT_ENABLED,
    MAXINTEL_PRODUCT_SECRET: process.env.MAXINTEL_PRODUCT_SECRET,
  });
  if (!enabled) return Response.json({ access: "chat_disabled", billingChecked: false }, { headers: { "Cache-Control": "no-store" } });
  if (!configured) return Response.json({ access: "chat_not_configured", billingChecked: false }, { headers: { "Cache-Control": "no-store" } });

  let chatAccessServices;
  try {
    ({ chatAccessServices } = await import("@/lib/chat/services"));
  } catch (error) {
    console.error("[chat-access] Service initialization failed", error instanceof Error ? error.name : "unknown error");
    return Response.json({ access: "service_unavailable", billingChecked: false }, { status: 503, headers: { "Cache-Control": "no-store" } });
  }
  const result = await checkChatAccess(caller, chatAccessServices, {
    enabled,
    configured,
  });
  const status = result.access === "caller_not_member" ? 403 : result.access === "service_unavailable" ? 503 : 200;
  return Response.json(publicChatAccess(result), { status, headers: { "Cache-Control": "no-store" } });
}
