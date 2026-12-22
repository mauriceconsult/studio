import assert from "node:assert/strict";
import { createServer, type IncomingHttpHeaders } from "node:http";
import test, { after, before } from "node:test";

import { type AccessServices } from "./access";
import { ChatMessageInFlightError, sendChatMessage } from "./client";
import { hashIdentityEmail } from "./identity-mapping";
import { handleChatTransport, type ChatRequest } from "./transport";

type RecordEntry = { path: string | undefined; headers: IncomingHttpHeaders; body: string };
type FakeMode =
  | { kind: "sse" }
  | { kind: "hold"; onClose: () => void }
  | { kind: "error"; status: number; code: string; retryAfter?: string }
  | { kind: "redirect" };

const records: RecordEntry[] = [];
let mode: FakeMode = { kind: "sse" };
let apiUrl = "";
const fake = createServer((request, response) => {
  const chunks: Buffer[] = [];
  request.on("data", (chunk: Buffer) => chunks.push(chunk));
  request.on("end", () => {
    records.push({ path: request.url, headers: request.headers, body: Buffer.concat(chunks).toString("utf8") });
    const current = mode;
    if (current.kind === "error") {
      response.writeHead(current.status, {
        "Content-Type": "application/json",
        ...(current.retryAfter ? { "Retry-After": current.retryAfter } : {}),
      });
      response.end(JSON.stringify({ code: current.code, error: "synthetic" }));
    } else if (current.kind === "redirect") {
      response.writeHead(302, { Location: "https://registry.npmjs.org/" });
      response.end();
    } else {
      response.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8" });
      if (current.kind === "hold") response.once("close", current.onClose);
      response.write('event: start\ndata: {"conversationId":"c"}\n\n');
      if (current.kind === "sse") {
        response.end('event: token\ndata: {"delta":"hi"}\n\nevent: done\ndata: {}\n\nevent: error\ndata: {}\n\n');
      }
    }
  });
});

before(async () => {
  await new Promise<void>((resolve, reject) => {
    fake.once("error", reject);
    fake.listen(0, "localhost", resolve);
  });
  const address = fake.address();
  if (!address || typeof address === "string" || address.address !== "127.0.0.1") {
    throw new Error("Fake Maxintel must bind to loopback");
  }
  process.env.CHAT_FAKE_MAXINTEL_PORT = String(address.port);
  apiUrl = `http://127.0.0.1:${address.port}`;
});

after(async () => {
  fake.closeAllConnections();
  await new Promise<void>((resolve, reject) => fake.close((error) => error ? reject(error) : resolve()));
  delete process.env.CHAT_FAKE_MAXINTEL_PORT;
});

const caller = { userId: "user_Caller", orgId: "org_One" };
const managerUserId = "22222222-2222-4222-8222-222222222222";
const secret = "synthetic-product-secret";
const input: ChatRequest = {
  conversationId: "conversation-1",
  messageId: "message-1",
  messages: [{ role: "user", content: "Hello" }],
};

function services(): AccessServices {
  return {
    getRole: async () => "org:member",
    getOwner: async () => "user_Owner",
    getMapping: async () => ({
      managerUserId,
      emailHash: hashIdentityEmail("owner@example.test"),
      needsReview: false,
      deleted: false,
    }),
    getIdentity: async () => ({ status: "found", email: "owner@example.test" }),
    hasSubscription: async () => true,
  };
}

function request(
  body: unknown,
  options: { signal?: AbortSignal; url?: string; headers?: Record<string, string>; raw?: boolean } = {},
) {
  return new Request(options.url ?? "http://127.0.0.1/api/chat", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...options.headers },
    body: options.raw ? String(body) : JSON.stringify(body),
    signal: options.signal,
  });
}

function send(body: unknown, service = services(), options: Parameters<typeof request>[1] = {}) {
  return handleChatTransport(request(body, options), caller, service, { enabled: true, secret, apiUrl });
}

function reset() {
  records.length = 0;
  mode = { kind: "sse" };
}

async function waitFor(promise: Promise<void>, description = "fake upstream disconnect") {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error(`Timed out waiting for ${description}`)), 5000);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

test("sends only stored identity headers and approved body, preserving SSE bytes", async () => {
  reset();
  const response = await send(input, services(), { headers: { Authorization: "Bearer synthetic-browser-value" } });
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type") ?? "", /^text\/event-stream/);
  assert.equal(await response.text(), 'event: start\ndata: {"conversationId":"c"}\n\nevent: token\ndata: {"delta":"hi"}\n\nevent: done\ndata: {}\n\nevent: error\ndata: {}\n\n');
  assert.equal(records.length, 1);
  assert.equal(records[0].path, "/platform/chat");
  assert.equal(records[0].headers["x-product-id"], "studio");
  assert.equal(records[0].headers["x-product-secret"], secret);
  assert.equal(records[0].headers["x-manager-user-id"], managerUserId);
  assert.equal(records[0].headers["content-type"], "application/json");
  assert.equal(records[0].headers.authorization, undefined);
  assert.deepEqual(Object.keys(records[0].headers).filter((key) => key.startsWith("x-")).sort(), [
    "x-manager-user-id", "x-product-id", "x-product-secret",
  ]);
  assert.deepEqual(JSON.parse(records[0].body), input);
  assert.deepEqual(Object.keys(JSON.parse(records[0].body)).sort(), ["conversationId", "messageId", "messages"]);
});

test("rejects spoofed, unknown, model, system, identity and organization fields", async () => {
  reset();
  for (const field of ["userId", "clerkUserId", "managerUserId", "orgId", "model", "system", "extra"]) {
    const response = await send({ ...input, [field]: "forged" });
    assert.equal(response.status, 400, field);
  }
  assert.equal((await send({ ...input, messages: [{ role: "system", content: "forged" }] })).status, 400);
  assert.equal((await send({ ...input, messages: [{ role: "user", content: "hello", orgId: "forged" }] })).status, 400);
  assert.equal((await send(input, services(), { url: "http://127.0.0.1/api/chat?orgId=forged" })).status, 400);
  for (const header of ["x-manager-user-id", "x-product-id", "x-product-secret", "x-org-id", "x-model", "x-system"]) {
    assert.equal((await send(input, services(), { headers: { [header]: "forged" } })).status, 400);
  }
  assert.equal(records.length, 0);
});

test("rechecks the mapping after receiving a delayed request body", async () => {
  reset();
  let releaseBody: () => void = () => { throw new Error("Missing body release"); };
  let readingBody: () => void = () => { throw new Error("Missing body signal"); };
  const bodyStarted = new Promise<void>((resolve) => { readingBody = resolve; });
  const bodyGate = new Promise<void>((resolve) => { releaseBody = resolve; });
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      readingBody();
      await bodyGate;
      controller.enqueue(new TextEncoder().encode(JSON.stringify(input)));
      controller.close();
    },
  }, { highWaterMark: 0 });
  const init: RequestInit & { duplex: "half" } = {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body,
    duplex: "half",
  };
  const value = services();
  const originalMapping = value.getMapping;
  let active = true;
  value.getMapping = async (userId) => active ? originalMapping(userId) : null;
  const response = handleChatTransport(
    new Request("http://127.0.0.1/api/chat", init),
    caller,
    value,
    { enabled: true, secret, apiUrl },
  );
  await waitFor(bodyStarted, "request body read");
  active = false;
  releaseBody();
  assert.equal((await (await response).json()).access, "owner_not_found");
  assert.equal(records.length, 0);
});

test("enforces message count, character, role, ID and raw byte limits", async () => {
  reset();
  assert.equal((await send({ ...input, messages: [] })).status, 400);
  assert.equal((await send({ ...input, messages: Array.from({ length: 21 }, () => ({ role: "user", content: "a" })) })).status, 400);
  assert.equal((await send({ ...input, messages: [{ role: "user", content: "a".repeat(4001) }] })).status, 400);
  assert.equal((await send({ ...input, messages: [{ role: "assistant", content: "a" }] })).status, 400);
  assert.equal((await send({ ...input, messageId: "a".repeat(201) })).status, 400);

  const boundary: ChatRequest = {
    ...input,
    messages: Array.from({ length: 20 }, () => ({ role: "user", content: "a".repeat(4000) })),
  };
  let extra = 96 * 1024 - Buffer.byteLength(JSON.stringify(boundary));
  assert.ok(extra > 0 && extra < 80_000);
  for (const message of boundary.messages) {
    const count = Math.min(4000, extra);
    message.content = "é".repeat(count) + "a".repeat(4000 - count);
    extra -= count;
  }
  assert.equal(extra, 0);
  assert.equal(Buffer.byteLength(JSON.stringify(boundary)), 96 * 1024);
  const accepted = await send(boundary);
  assert.equal(accepted.status, 200);
  await accepted.text();

  const remaining = boundary.messages.find((message) => message.content.includes("a"));
  assert.ok(remaining);
  remaining.content = remaining.content.replace("a", "é");
  assert.equal(Buffer.byteLength(JSON.stringify(boundary)), 96 * 1024 + 1);
  assert.equal((await send(boundary)).status, 413);
  assert.equal(records.length, 1);
});

test("does not call upstream for any locally failing state", async () => {
  reset();
  const cases: { expected: string; alter: (value: AccessServices) => void }[] = [
    { expected: "caller_not_member", alter: (s) => { s.getRole = async () => null; } },
    { expected: "no_owner", alter: (s) => { s.getOwner = async () => null; } },
    { expected: "owner_not_found", alter: (s) => { s.getMapping = async () => null; } },
    { expected: "owner_not_found", alter: (s) => { s.getMapping = async () => ({ managerUserId, emailHash: "", needsReview: true, deleted: false }); } },
    { expected: "owner_not_member", alter: (s) => { s.getRole = async (_org, user) => user === caller.userId ? "org:member" : null; } },
    { expected: "no_subscription", alter: (s) => { s.hasSubscription = async () => false; } },
    { expected: "service_unavailable", alter: (s) => { s.getIdentity = async () => { throw new Error("synthetic outage"); }; } },
  ];
  for (const item of cases) {
    const value = services();
    item.alter(value);
    const response = await send(input, value);
    assert.equal((await response.json()).access, item.expected);
  }
  for (const config of [
    { enabled: false, secret, apiUrl },
    { enabled: true, secret: "", apiUrl },
    { enabled: true, secret: undefined, apiUrl },
  ]) {
    const response = await handleChatTransport(request(input), caller, services(), config);
    assert.equal((await response.json()).access, config.enabled ? "chat_not_configured" : "chat_disabled");
  }
  assert.equal(records.length, 0);
});

test("maps each upstream error and preserves Retry-After", async () => {
  reset();
  const cases = [
    { status: 402, code: "billing_required", access: "billing_required" },
    { status: 402, code: "insufficient_credit", access: "insufficient_credit" },
    { status: 404, code: "user_not_found", access: "owner_not_found" },
    { status: 429, code: "rate_limited", access: "rate_limited", retryAfter: "17" },
    { status: 503, code: "manager_unavailable", access: "service_unavailable" },
    { status: 409, code: "reservation_conflict", access: "reservation_conflict" },
    { status: 502, code: "provider_error", access: "provider_error" },
  ];
  for (const item of cases) {
    mode = { kind: "error", status: item.status, code: item.code, retryAfter: item.retryAfter };
    const response = await send(input);
    assert.equal(response.status, item.status);
    const body = await response.json();
    assert.equal(body.access, item.access);
    if (item.retryAfter) assert.equal(response.headers.get("Retry-After"), item.retryAfter);
    if (item.code === "reservation_conflict") {
      assert.equal(body.retryable, false);
      assert.match(body.message, /already being processed/);
    }
    if (item.code === "provider_error") assert.equal(body.retryable, true);
  }
  assert.equal(records.length, cases.length);
});

test("rejects upstream redirects rather than following them with product credentials", async () => {
  reset();
  mode = { kind: "redirect" };
  const response = await send(input);
  assert.equal(response.status, 503);
  assert.equal((await response.json()).access, "service_unavailable");
  assert.equal(records.length, 1);
});

test("aborting the incoming request disconnects the upstream stream", async () => {
  reset();
  let closed: () => void = () => { throw new Error("Missing close callback"); };
  const disconnected = new Promise<void>((resolve) => { closed = resolve; });
  mode = { kind: "hold", onClose: closed };
  const controller = new AbortController();
  const response = await send(input, services(), { signal: controller.signal });
  assert.equal(response.status, 200);
  assert.ok(response.body);
  const reader = response.body.getReader();
  assert.equal((await reader.read()).done, false);
  controller.abort();
  await waitFor(disconnected);
  reader.releaseLock();
  assert.equal(records.length, 1);
});

test("client prevents duplicate in-flight message IDs and releases them on cancellation", async () => {
  reset();
  let closed: () => void = () => { throw new Error("Missing close callback"); };
  const disconnected = new Promise<void>((resolve) => { closed = resolve; });
  mode = { kind: "hold", onClose: closed };
  const fetcher: typeof fetch = async (_resource, init) => handleChatTransport(
    new Request("http://127.0.0.1/api/chat", init),
    caller,
    services(),
    { enabled: true, secret, apiUrl },
  );
  const response = await sendChatMessage(input, undefined, fetcher);
  await assert.rejects(sendChatMessage(input, undefined, fetcher), ChatMessageInFlightError);
  assert.equal(records.length, 1);
  assert.ok(response.body);
  await response.body.cancel();
  await waitFor(disconnected);
  mode = { kind: "sse" };
  const next = await sendChatMessage(input, undefined, fetcher);
  await next.text();
  assert.equal(records.length, 2);
});
