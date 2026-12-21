import { z } from "zod";
import type { MaxintelChatMessage, MaxintelChatPayload } from "@/lib/ai/providers/maxintel";
import { buildChatSystemPrompt } from "@/lib/chat/prompt";
import {
  MAX_CHAT_MESSAGE_CHARS,
  MAX_CHAT_MESSAGES,
  MAX_CHAT_PAYLOAD_BYTES,
} from "@/lib/chat/constants";

const requestSchema = z
  .object({
    messages: z
      .array(
        z
          .object({
            role: z.enum(["user", "assistant"]),
            content: z.string().min(1).max(MAX_CHAT_MESSAGE_CHARS),
          })
          .strict(),
      )
      .min(1)
      .max(MAX_CHAT_MESSAGES),
  })
  .strict();

type ChatAuth = { userId: string | null; orgId: string | null };

export interface ChatHandlerDependencies {
  getAuth(): Promise<ChatAuth>;
  isOrganizationMember(userId: string, orgId: string): Promise<boolean>;
  isSubscribed(orgId: string): Promise<boolean>;
  getManagerUserId(clerkUserId: string): Promise<string>;
  getOrganizationContext(orgId: string, question: string): Promise<string>;
  sendToMaxintel(
    payload: MaxintelChatPayload,
    signal: AbortSignal,
  ): Promise<Response>;
  checkRateLimit(userId: string): {
    allowed: boolean;
    retryAfterSeconds: number;
  };
}

type JsonBodyResult =
  | { ok: true; value: unknown }
  | { ok: false; code: "invalid_json" | "payload_too_large" };

async function readJsonBody(request: Request): Promise<JsonBodyResult> {
  const contentLength = Number(request.headers.get("content-length"));
  if (Number.isFinite(contentLength) && contentLength > MAX_CHAT_PAYLOAD_BYTES) {
    return { ok: false, code: "payload_too_large" };
  }

  if (!request.body) return { ok: false, code: "invalid_json" };

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    totalBytes += value.byteLength;
    if (totalBytes > MAX_CHAT_PAYLOAD_BYTES) {
      await reader.cancel().catch(() => undefined);
      return { ok: false, code: "payload_too_large" };
    }
    chunks.push(value);
  }

  const bytes = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }

  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return { ok: true, value: JSON.parse(text) as unknown };
  } catch {
    return { ok: false, code: "invalid_json" };
  }
}

function jsonError(code: string, status: number, message?: string): Response {
  return Response.json(
    { code, ...(message ? { message } : {}) },
    { status },
  );
}

function isInsufficientCreditResponse(data: unknown): boolean {
  return (
    typeof data === "object" &&
    data !== null &&
    "code" in data &&
    data.code === "insufficient_credit"
  );
}

function streamResponse(upstream: Response, request: Request): Response {
  const reader = upstream.body!.getReader();
  const encoder = new TextEncoder();
  const errorEvent = encoder.encode(
    'event: error\ndata: {"code":"stream_error","message":"The chat stream was interrupted."}\n\n',
  );

  const removeAbortListener = () =>
    request.signal.removeEventListener("abort", cancelUpstream);
  const cancelUpstream = () => {
    void reader.cancel(request.signal.reason).catch(() => undefined);
  };

  if (request.signal.aborted) {
    cancelUpstream();
  } else {
    request.signal.addEventListener("abort", cancelUpstream, { once: true });
  }

  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { done, value } = await reader.read();
        if (done) {
          removeAbortListener();
          controller.close();
          return;
        }
        controller.enqueue(value);
      } catch {
        removeAbortListener();
        if (request.signal.aborted) {
          controller.close();
          return;
        }
        controller.enqueue(errorEvent);
        controller.close();
      }
    },
    async cancel(reason) {
      removeAbortListener();
      await reader.cancel(reason);
    },
  });

  return new Response(body, {
    status: upstream.status,
    headers: {
      "Content-Type": upstream.headers.get("content-type") ?? "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      "X-Accel-Buffering": "no",
    },
  });
}

export function createChatHandler(dependencies: ChatHandlerDependencies) {
  return async function handleChatRequest(request: Request): Promise<Response> {
    try {
      const { userId, orgId } = await dependencies.getAuth();
      if (!userId) return jsonError("unauthorized", 401);
      if (!orgId) return jsonError("organization_required", 403);

      if (!(await dependencies.isOrganizationMember(userId, orgId))) {
        return jsonError("organization_membership_required", 403);
      }

      const rateLimit = dependencies.checkRateLimit(userId);
      if (!rateLimit.allowed) {
        return new Response(
          JSON.stringify({ code: "rate_limited" }),
          {
            status: 429,
            headers: {
              "Content-Type": "application/json",
              "Retry-After": String(rateLimit.retryAfterSeconds),
            },
          },
        );
      }

      const body = await readJsonBody(request);
      if (!body.ok) {
        return jsonError(
          body.code,
          body.code === "payload_too_large" ? 413 : 400,
        );
      }

      const parsed = requestSchema.safeParse(body.value);
      if (!parsed.success) {
        const oversizedMessage = parsed.error.issues.some(
          (issue) =>
            issue.code === "too_big" &&
            issue.path.at(-1) === "content",
        );
        const oversizedHistory = parsed.error.issues.some(
          (issue) =>
            issue.code === "too_big" &&
            issue.path.length === 1 &&
            issue.path[0] === "messages",
        );
        if (oversizedMessage) {
          return jsonError("message_too_long", 413);
        }
        if (oversizedHistory) {
          return jsonError("history_too_large", 413);
        }
        return jsonError("invalid_request", 400);
      }

      if (!(await dependencies.isSubscribed(orgId))) {
        return jsonError("no_subscription", 402);
      }

      const messages = parsed.data.messages as MaxintelChatMessage[];
      const latestQuestion =
        [...messages].reverse().find((message) => message.role === "user")
          ?.content ?? "";
      const [managerUserId, context] = await Promise.all([
        dependencies.getManagerUserId(userId),
        dependencies.getOrganizationContext(orgId, latestQuestion),
      ]);

      const payload: MaxintelChatPayload = {
        userId: managerUserId,
        organizationId: orgId,
        systemPrompt: buildChatSystemPrompt(context),
        messages,
      };

      const payloadBytes = new TextEncoder().encode(
        JSON.stringify(payload),
      ).byteLength;
      if (payloadBytes > MAX_CHAT_PAYLOAD_BYTES) {
        return jsonError("payload_too_large", 413);
      }

      const upstream = await dependencies.sendToMaxintel(
        payload,
        request.signal,
      );
      if (upstream.status === 402) {
        const errorBody: unknown = await upstream
          .clone()
          .json()
          .catch(() => null);
        if (isInsufficientCreditResponse(errorBody)) {
          return jsonError("insufficient_credit", 402);
        }
      }
      if (!upstream.ok || !upstream.body) {
        return jsonError("upstream_error", 502);
      }
      if (
        !upstream.headers
          .get("content-type")
          ?.toLowerCase()
          .startsWith("text/event-stream")
      ) {
        return jsonError("invalid_upstream_stream", 502);
      }

      return streamResponse(upstream, request);
    } catch (error) {
      console.error(
        "[chat] Request failed",
        error instanceof Error ? error.name : "UnknownError",
      );
      return jsonError("chat_unavailable", 503);
    }
  };
}
