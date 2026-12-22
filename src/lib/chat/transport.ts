import { z } from "zod";

import { runWithChatAccess, type AccessServices, type ChatCaller, type LocalAccess } from "./access";
import { mapUpstreamChatError } from "./upstream";

const BODY_LIMIT = 96 * 1024;
const ERROR_LIMIT = 16 * 1024;
const chatRequest = z.strictObject({
  conversationId: z.string().min(1).max(200),
  messageId: z.string().min(1).max(200),
  messages: z.array(z.strictObject({
    role: z.enum(["user", "assistant"]),
    content: z.string().max(4000),
  })).min(1).max(20),
}).refine((value) => value.messages[value.messages.length - 1]?.role === "user");

export type ChatRequest = z.infer<typeof chatRequest>;

type TransportConfig = {
  enabled: boolean;
  secret: string | undefined;
  apiUrl: string;
};

class BodyTooLarge extends Error {}

async function readLimited(body: ReadableStream<Uint8Array> | null, limit: number): Promise<string> {
  if (!body) return "";
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > limit) {
        await reader.cancel();
        throw new BodyTooLarge();
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const combined = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder("utf-8", { fatal: true }).decode(combined);
}

function jsonResponse(body: unknown, status: number, headers?: Record<string, string>): Response {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store", ...headers } });
}

function localFailure(result: Exclude<LocalAccess, { access: "ok" }>): Response {
  const statuses = {
    caller_not_member: 403,
    chat_disabled: 403,
    chat_not_configured: 503,
    no_owner: 409,
    owner_not_member: 403,
    owner_not_found: 404,
    no_subscription: 403,
    service_unavailable: 503,
  } as const;
  return jsonResponse(result, statuses[result.access]);
}

function endpointFor(apiUrl: string): URL {
  const endpoint = new URL(`${apiUrl.replace(/\/+$/, "")}/platform/chat`);
  const localHttp = process.env.NODE_ENV !== "production" &&
    endpoint.protocol === "http:" && endpoint.hostname === "127.0.0.1";
  if (
    (endpoint.protocol !== "https:" && !localHttp) ||
    endpoint.username || endpoint.password || endpoint.search || endpoint.hash
  ) {
    throw new Error("Invalid Maxintel endpoint");
  }
  return endpoint;
}

async function forwardChat(
  request: Request,
  input: ChatRequest,
  managerUserId: string,
  secret: string,
  apiUrl: string,
): Promise<Response> {
  const controller = new AbortController();
  const abort = () => controller.abort(request.signal.reason);
  if (request.signal.aborted) abort();
  else request.signal.addEventListener("abort", abort, { once: true });
  const cleanup = () => request.signal.removeEventListener("abort", abort);
  let upstream: Response;
  try {
    upstream = await fetch(endpointFor(apiUrl), {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-product-id": "studio",
        "x-product-secret": secret,
        "x-manager-user-id": managerUserId,
      },
      body: JSON.stringify(input),
      signal: controller.signal,
      redirect: "error",
      cache: "no-store",
    });
  } catch (error) {
    cleanup();
    if (request.signal.aborted) return jsonResponse({ access: "service_unavailable" }, 499);
    console.error("[chat-transport] Upstream request failed", error instanceof Error ? error.name : "unknown error");
    return jsonResponse({ access: "service_unavailable", retryable: true }, 503);
  }

  if (!upstream.ok) {
    let code: string | undefined;
    try {
      const parsed: unknown = JSON.parse(await readLimited(upstream.body, ERROR_LIMIT));
      const result = z.object({ code: z.string() }).safeParse(parsed);
      if (result.success) code = result.data.code;
    } catch (error) {
      if (request.signal.aborted) {
        cleanup();
        return jsonResponse({ access: "service_unavailable" }, 499);
      }
      console.error("[chat-transport] Invalid upstream error response", error instanceof Error ? error.name : "unknown error");
    }
    cleanup();
    const mapped = mapUpstreamChatError(upstream.status, code, upstream.headers.get("Retry-After"));
    const status = mapped.access === "service_unavailable" ? 503 : upstream.status;
    return jsonResponse(mapped, status, mapped.retryAfter ? { "Retry-After": mapped.retryAfter } : undefined);
  }

  const contentType = upstream.headers.get("Content-Type")?.split(";", 1)[0].trim().toLowerCase();
  if (upstream.status !== 200 || contentType !== "text/event-stream" || !upstream.body) {
    controller.abort();
    cleanup();
    console.error("[chat-transport] Invalid upstream stream response", upstream.status);
    return jsonResponse({ access: "service_unavailable", retryable: true }, 503);
  }

  const reader = upstream.body.getReader();
  const stream = new ReadableStream<Uint8Array>({
    async pull(streamController) {
      try {
        const chunk = await reader.read();
        if (chunk.done) {
          cleanup();
          streamController.close();
        } else {
          streamController.enqueue(chunk.value);
        }
      } catch (error) {
        cleanup();
        streamController.error(error);
      }
    },
    async cancel(reason) {
      try {
        await reader.cancel(reason);
      } finally {
        controller.abort();
        cleanup();
      }
    },
  });
  return new Response(stream, {
    headers: {
      "Content-Type": upstream.headers.get("Content-Type") ?? "text/event-stream",
      "Cache-Control": "no-store",
      "X-Accel-Buffering": "no",
    },
  });
}

export async function handleChatTransport(
  request: Request,
  caller: ChatCaller,
  services: AccessServices,
  config: TransportConfig,
): Promise<Response> {
  const secret = config.secret;
  const forbiddenHeaders = [
    "x-product-id", "x-product-secret", "x-manager-user-id",
    "x-clerk-user-id", "x-user-id", "x-org-id", "x-model", "x-system",
  ];
  if (
    new URL(request.url).search ||
    forbiddenHeaders.some((name) => request.headers.has(name))
  ) {
    return jsonResponse({ error: "Unexpected request fields" }, 400);
  }
  const contentType = request.headers.get("Content-Type")?.split(";", 1)[0].trim().toLowerCase();
  if (contentType !== "application/json") return jsonResponse({ error: "Expected JSON" }, 415);

  let raw: string;
  try {
    raw = await readLimited(request.body, BODY_LIMIT);
  } catch (error) {
    if (error instanceof BodyTooLarge) return jsonResponse({ error: "Request body too large" }, 413);
    if (request.signal.aborted) return jsonResponse({ error: "Request aborted" }, 499);
    console.error("[chat-transport] Reading request failed", error instanceof Error ? error.name : "unknown error");
    return jsonResponse({ error: "Invalid request body" }, 400);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return jsonResponse({ error: "Invalid request body" }, 400);
  }
  const input = chatRequest.safeParse(parsed);
  if (!input.success) return jsonResponse({ error: "Invalid request body" }, 400);

  const result = await runWithChatAccess(
    caller,
    services,
    { enabled: config.enabled, configured: Boolean(secret?.trim()) },
    async (managerUserId) => {
      if (!secret) throw new Error("Missing configured chat secret");
      return forwardChat(request, input.data, managerUserId, secret, config.apiUrl);
    },
  );
  return result.access === "ok" ? result.value : localFailure(result.access);
}
