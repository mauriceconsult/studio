import assert from "node:assert/strict";
import test from "node:test";

import { checkChatAccess, createIdentityCache, publicChatAccess, readChatConfig, runWithChatAccess, type AccessServices } from "./access";
import { hashIdentityEmail } from "./identity-mapping";
import { mapUpstreamChatError } from "./upstream";

const caller = { userId: "user_Caller", orgId: "org_One" };
const configured = { enabled: true, configured: true };

function fixture() {
  const calls: string[] = [];
  const services: AccessServices = {
    async getRole(org, user) {
      calls.push(`role:${org}:${user}`);
      return "org:member";
    },
    async getOwner(org) {
      calls.push(`owner:${org}`);
      return "user_Owner";
    },
    async getMapping(user) {
      calls.push(`mapping:${user}`);
      return {
        managerUserId: "manager-synthetic",
        emailHash: hashIdentityEmail("owner@example.test"),
        needsReview: false,
        deleted: false,
      };
    },
    async getIdentity(user) {
      calls.push(`identity:${user}`);
      return { status: "found", email: "OWNER@example.test" };
    },
    async hasSubscription(org) {
      calls.push(`subscription:${org}`);
      return true;
    },
  };
  return { calls, services };
}

test("local eligibility reports billing unchecked and never exposes the Manager ID", async () => {
  const { calls, services } = fixture();
  const result = await checkChatAccess(caller, services, configured);
  assert.deepEqual(result, { access: "ok", billingChecked: false, managerUserId: "manager-synthetic" });
  assert.deepEqual(publicChatAccess(result), { access: "ok", billingChecked: false });
  assert.deepEqual(calls, [
    "role:org_One:user_Caller", "owner:org_One", "mapping:user_Owner",
    "identity:user_Owner", "role:org_One:user_Owner", "subscription:org_One",
  ]);
});

test("chat is disabled by default and an unset or empty secret is unconfigured", () => {
  assert.deepEqual(readChatConfig({}), { enabled: false, configured: false });
  assert.deepEqual(readChatConfig({ CHAT_ENABLED: "true" }), { enabled: true, configured: false });
  assert.deepEqual(readChatConfig({ CHAT_ENABLED: "true", MAXINTEL_PRODUCT_SECRET: "" }), { enabled: true, configured: false });
  assert.deepEqual(readChatConfig({ CHAT_ENABLED: "true", MAXINTEL_PRODUCT_SECRET: "   " }), { enabled: true, configured: false });
  assert.deepEqual(readChatConfig({ CHAT_ENABLED: "true", MAXINTEL_PRODUCT_SECRET: "synthetic" }), { enabled: true, configured: true });
});

test("disabled or unconfigured chat makes no service calls", async () => {
  for (const [config, expected] of [
    [{ enabled: false, configured: false }, "chat_disabled"],
    [{ enabled: true, configured: false }, "chat_not_configured"],
  ] as const) {
    const { calls, services } = fixture();
    assert.equal((await checkChatAccess(caller, services, config)).access, expected);
    let upstreamCalls = 0;
    await runWithChatAccess(caller, services, config, async () => { upstreamCalls++; });
    assert.equal(upstreamCalls, 0);
    assert.deepEqual(calls, []);
  }
});

test("local failures block the upstream operation", async () => {
  const cases: { state: string; alter: (services: AccessServices) => void }[] = [
    { state: "caller_not_member", alter: (s) => { s.getRole = async () => null; } },
    { state: "no_owner", alter: (s) => { s.getOwner = async () => null; } },
    { state: "owner_not_found", alter: (s) => { s.getMapping = async () => null; } },
    {
      state: "owner_not_found",
      alter: (s) => { s.getMapping = async () => ({ managerUserId: "x", emailHash: "x", needsReview: true, deleted: false }); },
    },
    {
      state: "owner_not_found",
      alter: (s) => { s.getMapping = async () => ({ managerUserId: "x", emailHash: "x", needsReview: false, deleted: true }); },
    },
    {
      state: "owner_not_found",
      alter: (s) => { s.getMapping = async () => ({ managerUserId: "x", emailHash: "", needsReview: false, deleted: false }); },
    },
    { state: "owner_not_found", alter: (s) => { s.getIdentity = async () => ({ status: "missing" }); } },
    { state: "owner_not_found", alter: (s) => { s.getIdentity = async () => ({ status: "found", email: "changed@example.test" }); } },
    { state: "owner_not_found", alter: (s) => { s.getIdentity = async () => ({ status: "found", email: null }); } },
    { state: "owner_not_member", alter: (s) => { s.getRole = async (_org, user) => user === caller.userId ? "org:member" : null; } },
    { state: "no_subscription", alter: (s) => { s.hasSubscription = async () => false; } },
    { state: "service_unavailable", alter: (s) => { s.getIdentity = async () => { throw new Error("synthetic Clerk outage"); }; } },
    { state: "service_unavailable", alter: (s) => { s.hasSubscription = async () => { throw new Error("synthetic billing outage"); }; } },
  ];

  for (const { state, alter } of cases) {
    const { services } = fixture();
    alter(services);
    let upstreamCalls = 0;
    const result = await runWithChatAccess(caller, services, configured, async () => { upstreamCalls++; });
    assert.notEqual(result.access, "ok");
    if (result.access === "ok") throw new Error("Expected local failure");
    assert.equal(result.access.access, state);
    assert.equal(upstreamCalls, 0);
    assert.equal(result.access.billingChecked, false);
  }
});

test("the guarded operation receives only the stored Manager ID after eligibility succeeds", async () => {
  const { services } = fixture();
  const result = await runWithChatAccess(caller, services, configured, async (managerUserId) => managerUserId);
  assert.deepEqual(result, { access: "ok", value: "manager-synthetic" });
});

test("missing and inactive mappings have explicit reasons", async () => {
  const { services } = fixture();
  services.getMapping = async () => null;
  assert.deepEqual(await checkChatAccess(caller, services, configured), {
    access: "owner_not_found", reason: "not_linked", billingChecked: false,
  });
  services.getMapping = async () => ({ managerUserId: "x", emailHash: "x", needsReview: true, deleted: false });
  assert.deepEqual(await checkChatAccess(caller, services, configured), {
    access: "owner_not_found", reason: "needs_review", billingChecked: false,
  });
});

test("owner membership is checked on every request", async () => {
  const { services } = fixture();
  let member = true;
  services.getRole = async (_org, user) => user === caller.userId || member ? "org:member" : null;
  assert.equal((await checkChatAccess(caller, services, configured)).access, "ok");
  member = false;
  assert.equal((await checkChatAccess(caller, services, configured)).access, "owner_not_member");
});

test("identity cache refreshes after 60 seconds and never caches failures", async () => {
  let time = 0;
  let calls = 0;
  let missing = false;
  let failure = false;
  const lookup = createIdentityCache(async () => {
    calls++;
    if (failure) throw new Error("offline");
    return missing ? { status: "missing" } : { status: "found", email: "owner@example.test" };
  }, () => time);
  assert.equal((await lookup("user_Owner")).status, "found");
  missing = true;
  time = 59_999;
  assert.equal((await lookup("user_Owner")).status, "found");
  time = 60_000;
  assert.equal((await lookup("user_Owner")).status, "missing");
  assert.equal(calls, 2);
  failure = true;
  time = 120_000;
  await assert.rejects(lookup("user_Owner"), /offline/);
  await assert.rejects(lookup("user_Owner"), /offline/);
  assert.equal(calls, 4);
});

test("missed Clerk changes fail closed after the identity cache expires", async () => {
  for (const change of ["email", "deletion", "outage"] as const) {
    const { services } = fixture();
    let time = 0;
    let changed = false;
    services.getIdentity = createIdentityCache(async () => {
      if (changed && change === "outage") throw new Error("synthetic Clerk outage");
      if (changed && change === "deletion") return { status: "missing" };
      return { status: "found", email: changed ? "changed@example.test" : "owner@example.test" };
    }, () => time);
    assert.equal((await checkChatAccess(caller, services, configured)).access, "ok");
    changed = true;
    time = 60_000;
    const result = await checkChatAccess(caller, services, configured);
    assert.equal(result.access, change === "outage" ? "service_unavailable" : "owner_not_found");
  }
});

test("documented upstream codes retain distinctions and retry policy", () => {
  assert.deepEqual(mapUpstreamChatError(402, "billing_required", null), { access: "billing_required", retryable: false });
  assert.deepEqual(mapUpstreamChatError(402, "insufficient_credit", null), { access: "insufficient_credit", retryable: false });
  assert.deepEqual(mapUpstreamChatError(404, "user_not_found", null), { access: "owner_not_found", retryable: false });
  assert.deepEqual(mapUpstreamChatError(429, "rate_limited", "17"), { access: "rate_limited", retryable: true, retryAfter: "17" });
  assert.deepEqual(mapUpstreamChatError(429, "rate_limited", "invalid"), { access: "rate_limited", retryable: true });
  assert.deepEqual(mapUpstreamChatError(409, "reservation_conflict", null), {
    access: "reservation_conflict", retryable: false, message: "This message is already being processed.",
  });
  assert.deepEqual(mapUpstreamChatError(502, "provider_error", null), {
    access: "provider_error", retryable: true, message: "The chat provider failed. Please try again.",
  });
  assert.deepEqual(mapUpstreamChatError(503, "manager_unavailable", null), { access: "service_unavailable", retryable: true });
});
