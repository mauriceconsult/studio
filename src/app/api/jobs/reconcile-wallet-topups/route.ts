import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { env } from "@/lib/env";
import { prisma } from "@/lib/db";
import { getBillingStatus } from "@/lib/platform";
import { queryDarajaStkPush } from "@/lib/payments/daraja";
import {
  failWalletTopUp,
  reconcileDarajaWalletTopUp,
  settleWalletTopUp,
} from "@/lib/payments/handlers/wallet-topups";

function isAuthorized(request: Request): boolean {
  const secret = env.CRON_SECRET ?? env.WALLET_RECONCILE_SECRET;
  const candidate = request.headers.get("authorization")?.replace(/^Bearer /, "");
  if (!secret || !candidate) return false;
  const actualBytes = Buffer.from(candidate);
  const secretBytes = Buffer.from(secret);
  return actualBytes.length === secretBytes.length &&
    timingSafeEqual(actualBytes, secretBytes);
}

export async function POST(request: Request) {
  if (!isAuthorized(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const staleBefore = new Date(Date.now() - 5 * 60 * 1000);
  const attempts = await prisma.walletTopUp.findMany({
    where: { status: "pending", createdAt: { lt: staleBefore } },
    orderBy: { createdAt: "asc" },
    take: 25,
  });
  const results = await Promise.allSettled(attempts.map(async (attempt) => {
    if (attempt.provider === "MPESA" && attempt.checkoutRequestId) {
      const result = await queryDarajaStkPush(attempt.checkoutRequestId);
      await reconcileDarajaWalletTopUp(attempt.id, result);
    } else if (attempt.provider === "MTN" && attempt.referenceId) {
      const result = await getBillingStatus(attempt.referenceId);
      if (result.status === "SUCCESSFUL") await settleWalletTopUp(attempt.id);
      else if (result.status === "CANCELLED") {
        await failWalletTopUp(attempt.id, "cancelled", undefined, result.reason);
      } else if (result.status === "FAILED") {
        await failWalletTopUp(attempt.id, "failed", undefined, result.reason);
      }
    }
  }));
  const failed = results.flatMap((result, index) =>
    result.status === "rejected"
      ? [{ id: attempts[index].id, error: String(result.reason) }]
      : [],
  );
  if (failed.length) {
    console.error("[wallet-reconcile] Some attempts could not be queried", failed);
  }
  return NextResponse.json({
    examined: attempts.length,
    reconciled: results.length - failed.length,
    failed,
  }, { status: failed.length ? 502 : 200 });
}
