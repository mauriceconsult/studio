import assert from "node:assert/strict";
import { mock, test } from "node:test";
import type { AccessServices } from "./access";

let session: { userId: string | null; orgId: string | null } = {
  userId: "user_fixture",
  orgId: "org_fixture",
};
let role: string | null = "org:admin";
let metadata: { country?: unknown; billingProvider?: unknown } | null | undefined = null;
let userError: Error | null = null;
const client = {
  organizations: {
    async getOrganizationMembershipList() {
      return { data: role ? [{ role, publicUserData: { userId: "user_fixture" } }] : [] };
    },
    async getOrganization() {
      return { publicMetadata: metadata };
    },
  },
  users: {
    async getUser() {
      if (userError) throw userError;
      return {
        primaryEmailAddressId: "primary",
        emailAddresses: [{ id: "secondary", emailAddress: "other@example.test" }, { id: "primary", emailAddress: "owner@example.test" }],
      };
    },
  },
};

class MissingUser extends Error {
  status = 404;
}

mock.module("@clerk/nextjs/server", {
  namedExports: { auth: async () => session, clerkClient: async () => client },
});
mock.module("@clerk/nextjs/errors", {
  namedExports: { isClerkAPIResponseError: (error: unknown) => error instanceof MissingUser },
});

test("chat identity facade preserves session, membership and user lookup behavior", async () => {
  const { getChatSession, getChatMemberRole, isOrgMember, getClerkUserSnapshot } = await import("./identity-facade");
  assert.deepEqual(await getChatSession(), { userId: "user_fixture", orgId: "org_fixture", platformUserId: "user_fixture" });
  const controller = new AbortController();
  controller.abort();
  assert.equal(await getChatSession(new Request("http://127.0.0.1/", { signal: controller.signal })), null);
  session = { userId: "user_fixture", orgId: null };
  assert.equal(await getChatSession(), null);
  session = { userId: "user_fixture", orgId: "org_fixture" };
  assert.equal(await getChatMemberRole("org_fixture", "user_fixture"), "org:admin");
  assert.equal(await isOrgMember("org_fixture", "user_fixture"), true);
  assert.equal(await getChatMemberRole("org_fixture", "other_user"), null);
  role = null;
  assert.equal(await isOrgMember("org_fixture", "user_fixture"), false);
  role = "org:admin";
  assert.deepEqual(await getClerkUserSnapshot("user_fixture"), { status: "found", email: "owner@example.test" });
  userError = new MissingUser();
  assert.deepEqual(await getClerkUserSnapshot("user_fixture"), { status: "missing" });
  const outage = new Error("synthetic outage");
  userError = outage;
  await assert.rejects(getClerkUserSnapshot("user_fixture"), (error) => error === outage);
  userError = null;
});

test("malformed country preserves the original market resolver TypeError", async () => {
  const { assertActiveSubscription } = await import("../subscription-guard");
  metadata = { country: 42 };
  await assert.rejects(
    assertActiveSubscription("org_fixture", { allowTestBypass: false, getOrganizationMetadata: async () => metadata }),
    { name: "TypeError", message: "country.toUpperCase is not a function" },
  );
  metadata = null;
});

test("missing organization metadata fails closed without an upstream call", async () => {
  const { hashIdentityEmail } = await import("./identity-mapping");
  const { runWithChatAccess } = await import("./access");
  const { chatAccessServices } = await import("./services");
  const services: AccessServices = {
    ...chatAccessServices,
    getRole: async () => "org:member",
    getOwner: async () => "user_fixture",
    getMapping: async () => ({
      managerUserId: "manager-fixture",
      emailHash: hashIdentityEmail("owner@example.test"),
      needsReview: false,
      deleted: false,
    }),
    getIdentity: async () => ({ status: "found", email: "owner@example.test" }),
  };
  for (const value of [null, undefined]) {
    metadata = value;
    let upstreamCalls = 0;
    const result = await runWithChatAccess(
      { userId: "user_fixture", orgId: "org_fixture" },
      services,
      { enabled: true, configured: true },
      async () => { upstreamCalls++; },
    );
    assert.deepEqual(result, { access: { access: "service_unavailable", billingChecked: false } });
    assert.equal(upstreamCalls, 0);
  }
});
