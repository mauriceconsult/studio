import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { env } from "@/lib/env";
import { prisma } from "@/lib/db";
import { queryDarajaStkPush } from "@/lib/payments/daraja";
import { reconcileDarajaWalletTopUp } from "@/lib/payments/handlers/wallet-topups";

interface DarajaCallback {
  Body?: {
    stkCallback?: {
      CheckoutRequestID?: string;
      MerchantRequestID?: string;
    };
  };
}

function isValidToken(candidate: string): boolean {
  const expected = env.DARAJA_CALLBACK_TOKEN;
  if (!expected) return false;
  const candidateBuffer = Buffer.from(candidate);
  const expectedBuffer = Buffer.from(expected);
  return candidateBuffer.length === expectedBuffer.length &&
    timingSafeEqual(candidateBuffer, expectedBuffer);
}

export async function POST(
  request: Request,
  context: { params: Promise<{ token: string }> },
) {
  const { token } = await context.params;
  if (!isValidToken(token)) {
    return NextResponse.json({ received: false }, { status: 404 });
  }

  try {
    const payload = (await request.json()) as DarajaCallback;
    const callback = payload.Body?.stkCallback;
    const checkoutRequestId = callback?.CheckoutRequestID;
    if (!checkoutRequestId) {
      return NextResponse.json({ received: false }, { status: 400 });
    }

    const topUp = await prisma.walletTopUp.findUnique({
      where: { checkoutRequestId },
      select: { id: true, status: true, merchantRequestId: true },
    });
    if (!topUp || topUp.status !== "pending") {
      return NextResponse.json({ received: true });
    }
    if (
      callback.MerchantRequestID &&
      topUp.merchantRequestId &&
      callback.MerchantRequestID !== topUp.merchantRequestId
    ) {
      console.error("[wallet-callback] Merchant request ID mismatch", {
        topUpId: topUp.id,
      });
      return NextResponse.json({ received: false }, { status: 400 });
    }

    const result = await queryDarajaStkPush(checkoutRequestId);
    await reconcileDarajaWalletTopUp(topUp.id, result);
    return NextResponse.json({ received: true });
  } catch (error) {
    console.error("[wallet-callback] Daraja verification failed", error);
    return NextResponse.json({ received: false }, { status: 500 });
  }
}
