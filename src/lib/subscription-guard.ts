/**
 * lib/subscription-guard.ts
 *
 * Single subscription check used by every generation router.
 * Checks only the subscription provider selected by the organization's
 * saved billing provider: MTN MoMo, Daraja, or Polar.
 *
 * Throws TRPCError FORBIDDEN if neither source has an active subscription.
 *
 * Usage:
 *   await assertActiveSubscription(ctx.orgId);
 */

import { TRPCError } from "@trpc/server";
import { clerkClient } from "@clerk/nextjs/server";
import { polar } from "@/lib/polar";
import { prisma } from "@/lib/db";
import {
  assertMarketResolved,
  deriveMarket,
  type MarketOrUnresolved,
} from "@/lib/billing/market";
import type { Rail } from "@/lib/pricing/quote";

export async function assertActiveSubscription(
  orgId: string,
  options?: {
    allowTestBypass?: boolean;
    getOrganizationMetadata?: (orgId: string) => Promise<{ country?: unknown; billingProvider?: unknown } | null | undefined>;
  },
): Promise<void> {
  // ── Dev test bypass ────────────────────────────────────────────────────────
  // Set ENABLE_TEST_BYPASS=true in .env.local to skip subscription checks.
  // Never set this in production — SKIP_ENV_VALIDATION will not help you here.
  if (
    options?.allowTestBypass !== false &&
    process.env.NODE_ENV === "development" &&
    process.env.ENABLE_TEST_BYPASS === "true"
  ) {
    return;
  }

  const metadata = options?.getOrganizationMetadata
    ? await options.getOrganizationMetadata(orgId)
    : (await (await clerkClient()).organizations.getOrganization({ organizationId: orgId })).publicMetadata;
  // Preserve the resolver's behavior for unvalidated Clerk metadata.
  const market: MarketOrUnresolved = Reflect.apply(deriveMarket, undefined, [metadata?.country]);
  assertMarketResolved(market, orgId);
  const configured = metadata?.billingProvider;
  const provider: Rail =
    configured === "momo" || configured === "mpesa" || configured === "polar"
      ? configured
      : market === "ug"
        ? "momo"
        : market === "ke"
          ? "mpesa"
          : "polar";

  if (provider === "momo") {
    const subscription = await prisma.momoSubscription.findUnique({
      where: { orgId },
      select: { status: true, expiresAt: true },
    });
    if (
      subscription?.status === "active" &&
      subscription.expiresAt > new Date()
    ) {
      return;
    }
  } else if (provider === "mpesa") {
    const subscription = await prisma.mpesaSubscription.findUnique({
      where: { orgId },
      select: { status: true, expiresAt: true },
    });
    if (
      subscription?.status === "active" &&
      subscription.expiresAt > new Date()
    ) {
      return;
    }
  } else {
    const customerState = await polar.customers.getStateExternal({
      externalId: orgId,
    });
    if ((customerState.activeSubscriptions ?? []).length > 0) return;
  }

  throw new TRPCError({
    code:    "FORBIDDEN",
    message: "SUBSCRIPTION_REQUIRED",
  });
}
