import { getChatSession } from "@/lib/chat/identity-facade";
import { readChatConfig } from "@/lib/chat/access";
import { handleChatTransport } from "@/lib/chat/transport";

export async function POST(request: Request) {
  const caller = await getChatSession(request);
  if (!caller) return Response.json({ error: "Unauthorized" }, { status: 401, headers: { "Cache-Control": "no-store" } });

  const secret = process.env.MAXINTEL_PRODUCT_SECRET;
  const config = readChatConfig({ CHAT_ENABLED: process.env.CHAT_ENABLED, MAXINTEL_PRODUCT_SECRET: secret });
  if (!config.enabled) return Response.json({ access: "chat_disabled", billingChecked: false }, { status: 403, headers: { "Cache-Control": "no-store" } });
  if (!config.configured) return Response.json({ access: "chat_not_configured", billingChecked: false }, { status: 503, headers: { "Cache-Control": "no-store" } });

  let chatAccessServices;
  try {
    ({ chatAccessServices } = await import("@/lib/chat/services"));
  } catch (error) {
    console.error("[chat-transport] Service initialization failed", error instanceof Error ? error.name : "unknown error");
    return Response.json({ access: "service_unavailable", billingChecked: false }, { status: 503, headers: { "Cache-Control": "no-store" } });
  }
  return handleChatTransport(request, caller, chatAccessServices, {
    enabled: config.enabled,
    secret,
    apiUrl: process.env.MAXINTEL_API_URL ?? "https://maxintel.maxnovate.com",
  });
}
