import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { env } from "@/lib/env";
import { resolveCaller } from "@/lib/auth";
import {
  currencyForProvider,
  isPaymentProviderEnabled,
  lastFourPhoneDigits,
  normalizeKenyanPhone,
} from "@/lib/payments/providers";
import {
  initiateDarajaStkPush,
  queryDarajaStkPush,
} from "@/lib/payments/daraja";
import {
  failWalletTopUp,
  reconcileDarajaWalletTopUp,
  settleWalletTopUp,
} from "@/lib/payments/handlers/wallet-topups";
import { getBillingStatus } from "@/lib/platform";

const schema = z.object({
  provider: z.enum(["MTN", "MPESA"]),
  amount: z.number().int().positive(),
  phone: z.string().min(9).max(16),
});

export async function POST(request: NextRequest) {
  const caller = await resolveCaller(request);
  if (!caller) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });
  }

  const { amount } = parsed.data;
  const provider = parsed.data.provider;
  const currency = currencyForProvider(provider);
  if (!isPaymentProviderEnabled(provider)) {
    return NextResponse.json(
      { error: "M-Pesa top-ups are not enabled yet" },
      { status: 503 },
    );
  }
  if (amount > 2_147_483_647) {
    return NextResponse.json(
      { error: `The ${currency} amount exceeds the supported wallet range` },
      { status: 400 },
    );
  }
  if (
    provider === "MTN" &&
    !(await prisma.momoCredits.findUnique({
      where: { orgId: caller.orgId },
      select: { id: true },
    }))
  ) {
    return NextResponse.json(
      { error: "The UGX wallet is not initialized for this organization" },
      { status: 409 },
    );
  }

  let phone: string;
  try {
    phone = currency === "KES"
      ? normalizeKenyanPhone(parsed.data.phone)
      : parsed.data.phone;
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Invalid phone number" },
      { status: 400 },
    );
  }

  const topUp = await prisma.walletTopUp.create({
    data: {
      orgId: caller.orgId,
      currency,
      provider,
      amount,
      phoneLast4: lastFourPhoneDigits(phone),
    },
    select: { id: true },
  });

  try {
    if (provider === "MPESA") {
      if (!env.DARAJA_CALLBACK_URL || !env.DARAJA_CALLBACK_TOKEN) {
        throw new Error("DARAJA_CALLBACK_URL and DARAJA_CALLBACK_TOKEN are required");
      }
      const callbackUrl = new URL(env.DARAJA_CALLBACK_URL);
      if (
        callbackUrl.protocol !== "https:" ||
        callbackUrl.pathname !== `/api/callbacks/${env.DARAJA_CALLBACK_TOKEN}`
      ) {
        throw new Error("DARAJA_CALLBACK_URL must use the tokenized callback path over HTTPS");
      }
      const stk = await initiateDarajaStkPush({
        amountKes: amount,
        phone,
        accountReference: `W${topUp.id.slice(-11)}`,
        transactionDesc: "Studio wallet",
        callbackUrl: callbackUrl.toString(),
      });
      await prisma.walletTopUp.update({
        where: { id: topUp.id },
        data: {
          checkoutRequestId: stk.CheckoutRequestID,
          merchantRequestId: stk.MerchantRequestID,
        },
      });
      return NextResponse.json({
        id: topUp.id,
        amount,
        currency,
        provider,
        customerMessage: stk.CustomerMessage,
      }, { status: 202 });
    }

    const response = await fetch(`${env.PLATFORM_API_URL}/api/momo-pay`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        orgId: caller.orgId,
        phone,
        amountUgx: amount,
        topUpId: topUp.id,
      }),
    });
    if (!response.ok) {
      const payload = (await response.json().catch(() => ({}))) as { error?: string };
      throw new Error(payload.error ?? "MTN top-up initiation failed");
    }

    const payload = (await response.json()) as { referenceId?: string };
    if (!payload.referenceId) {
      throw new Error("MTN top-up initiation returned no reference");
    }
    await prisma.walletTopUp.update({
      where: { id: topUp.id },
      data: { referenceId: payload.referenceId },
    });
    return NextResponse.json({
      id: topUp.id,
      amount,
      currency,
      provider,
      referenceId: payload.referenceId,
    }, { status: 202 });
  } catch (error) {
    await failWalletTopUp(
      topUp.id,
      "failed",
      undefined,
      error instanceof Error ? error.message : "Payment initiation failed",
    );
    console.error("[wallet-topup] Initiation failed", {
      topUpId: topUp.id,
      orgId: caller.orgId,
      error: error instanceof Error ? error.message : String(error),
    });
    return NextResponse.json(
      { error: "Could not start the wallet top-up" },
      { status: 502 },
    );
  }
}

export async function GET(request: NextRequest) {
  const caller = await resolveCaller(request);
  if (!caller) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const id = request.nextUrl.searchParams.get("id");
  if (!id) return NextResponse.json({ error: "Top-up id is required" }, { status: 400 });

  const topUp = await prisma.walletTopUp.findFirst({
    where: { id, orgId: caller.orgId },
  });
  if (!topUp) return NextResponse.json({ error: "Top-up not found" }, { status: 404 });

  if (topUp.status === "pending") {
    if (topUp.provider === "MPESA" && topUp.checkoutRequestId) {
      const result = await queryDarajaStkPush(topUp.checkoutRequestId);
      await reconcileDarajaWalletTopUp(topUp.id, result);
    } else if (topUp.provider === "MTN" && topUp.referenceId) {
      const result = await getBillingStatus(topUp.referenceId);
      if (result.status === "SUCCESSFUL") await settleWalletTopUp(topUp.id);
      else if (result.status === "CANCELLED") {
        await failWalletTopUp(topUp.id, "cancelled", undefined, result.reason);
      } else if (result.status === "FAILED") {
        await failWalletTopUp(topUp.id, "failed", undefined, result.reason);
      }
    }
  }

  const latest = await prisma.walletTopUp.findUniqueOrThrow({
    where: { id: topUp.id },
    select: {
      id: true,
      amount: true,
      currency: true,
      provider: true,
      status: true,
      receipt: true,
      resultCode: true,
      resultDescription: true,
    },
  });
  return NextResponse.json(latest);
}
