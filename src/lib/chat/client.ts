import type { ChatRequest } from "./transport";

const inFlight = new Set<string>();

export class ChatMessageInFlightError extends Error {
  constructor() {
    super("This message is already being processed.");
    this.name = "ChatMessageInFlightError";
  }
}

export async function sendChatMessage(
  input: ChatRequest,
  signal?: AbortSignal,
  fetcher: typeof fetch = fetch,
): Promise<Response> {
  const messageId = input.messageId;
  if (inFlight.has(messageId)) throw new ChatMessageInFlightError();
  inFlight.add(messageId);
  const release = () => inFlight.delete(messageId);
  try {
    const response = await fetcher("/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
      signal,
    });
    if (!response.ok || !response.body) {
      release();
      return response;
    }
    const reader = response.body.getReader();
    const cleanup = () => {
      signal?.removeEventListener("abort", onAbort);
      release();
    };
    const onAbort = () => {
      void reader.cancel().catch((error: unknown) => {
        console.error("[chat-client] Stream cancellation failed", error instanceof Error ? error.name : "unknown error");
      }).finally(cleanup);
    };
    if (signal?.aborted) onAbort();
    else signal?.addEventListener("abort", onAbort, { once: true });
    const stream = new ReadableStream<Uint8Array>({
      async pull(controller) {
        try {
          const chunk = await reader.read();
          if (chunk.done) {
            cleanup();
            controller.close();
          } else {
            controller.enqueue(chunk.value);
          }
        } catch (error) {
          cleanup();
          controller.error(error);
        }
      },
      async cancel(reason) {
        try {
          await reader.cancel(reason);
        } finally {
          cleanup();
        }
      },
    });
    return new Response(stream, { status: response.status, statusText: response.statusText, headers: response.headers });
  } catch (error) {
    release();
    throw error;
  }
}
