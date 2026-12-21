import type { MaxintelChatPayload } from "@/lib/ai/providers/maxintel";

export function createMaxintelChatClient(
  productSecret: string,
  fetcher: typeof fetch = fetch,
  baseUrl = "https://maxintel.maxnovate.com",
) {
  return (payload: MaxintelChatPayload, signal: AbortSignal) =>
    fetcher(`${baseUrl.replace(/\/$/, "")}/platform/chat`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "text/event-stream",
        "X-Platform-Key": productSecret,
      },
      body: JSON.stringify(payload),
      signal,
    });
}
