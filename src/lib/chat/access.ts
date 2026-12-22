import { hashIdentityEmail } from "./identity-mapping";

export type ChatCaller = { userId: string; orgId: string };
export type LocalAccessState =
  | "ok"
  | "no_owner"
  | "owner_not_member"
  | "owner_not_found"
  | "no_subscription"
  | "service_unavailable"
  | "chat_disabled"
  | "chat_not_configured"
  | "caller_not_member";

export type LocalAccess =
  | { access: "ok"; billingChecked: false; managerUserId: string }
  | { access: Exclude<LocalAccessState, "ok" | "owner_not_found">; billingChecked: false }
  | { access: "owner_not_found"; reason: "not_linked" | "needs_review"; billingChecked: false };

export type IdentityStatus =
  | { status: "found"; email: string | null }
  | { status: "missing" };

export type AccessServices = {
  getRole: (orgId: string, userId: string) => Promise<string | null>;
  getOwner: (orgId: string) => Promise<string | null>;
  getMapping: (userId: string) => Promise<{
    managerUserId: string;
    emailHash: string;
    needsReview: boolean;
    deleted: boolean;
  } | null>;
  getIdentity: (userId: string) => Promise<IdentityStatus>;
  hasSubscription: (orgId: string) => Promise<boolean>;
};

export function readChatConfig(env: { CHAT_ENABLED?: string; MAXINTEL_PRODUCT_SECRET?: string }) {
  return {
    enabled: env.CHAT_ENABLED === "true",
    configured: Boolean(env.MAXINTEL_PRODUCT_SECRET?.trim()),
  };
}

export async function checkChatAccess(
  caller: ChatCaller,
  services: AccessServices,
  config: { enabled: boolean; configured: boolean },
): Promise<LocalAccess> {
  const billingChecked = false as const;
  if (!config.enabled) return { access: "chat_disabled", billingChecked };
  if (!config.configured) return { access: "chat_not_configured", billingChecked };

  try {
    if (!await services.getRole(caller.orgId, caller.userId)) {
      return { access: "caller_not_member", billingChecked };
    }
    const owner = await services.getOwner(caller.orgId);
    if (!owner) return { access: "no_owner", billingChecked };

    const mapping = await services.getMapping(owner);
    if (!mapping) return { access: "owner_not_found", reason: "not_linked", billingChecked };
    if (mapping.needsReview || mapping.deleted || !mapping.emailHash) {
      return { access: "owner_not_found", reason: "needs_review", billingChecked };
    }

    const identity = await services.getIdentity(owner);
    if (
      identity.status === "missing" ||
      !identity.email ||
      hashIdentityEmail(identity.email) !== mapping.emailHash
    ) {
      return { access: "owner_not_found", reason: "needs_review", billingChecked };
    }
    if (!await services.getRole(caller.orgId, owner)) {
      return { access: "owner_not_member", billingChecked };
    }
    if (!await services.hasSubscription(caller.orgId)) {
      return { access: "no_subscription", billingChecked };
    }
    return { access: "ok", billingChecked, managerUserId: mapping.managerUserId };
  } catch (error) {
    console.error("[chat-access] Eligibility check failed", error instanceof Error ? error.name : "unknown error");
    return { access: "service_unavailable", billingChecked };
  }
}

export function publicChatAccess(result: LocalAccess) {
  if (result.access === "ok") return { access: result.access, billingChecked: false as const };
  return result;
}

export async function runWithChatAccess<T>(
  caller: ChatCaller,
  services: AccessServices,
  config: { enabled: boolean; configured: boolean },
  operation: (managerUserId: string) => Promise<T>,
): Promise<{ access: Exclude<LocalAccess, { access: "ok" }> } | { access: "ok"; value: T }> {
  const access = await checkChatAccess(caller, services, config);
  if (access.access !== "ok") return { access };
  return { access: "ok", value: await operation(access.managerUserId) };
}

export function createIdentityCache(
  load: (userId: string) => Promise<IdentityStatus>,
  now: () => number = Date.now,
) {
  const entries = new Map<string, { expiresAt: number; value: IdentityStatus }>();
  return async (userId: string): Promise<IdentityStatus> => {
    const timestamp = now();
    const entry = entries.get(userId);
    if (entry && entry.expiresAt > timestamp) return entry.value;
    const value = await load(userId);
    if (entries.size >= 1000 && !entries.has(userId)) {
      const oldest = entries.keys().next().value;
      if (oldest !== undefined) entries.delete(oldest);
    }
    entries.set(userId, { value, expiresAt: now() + 60_000 });
    return value;
  };
}
