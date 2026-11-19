import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { resolveCaller } from "@/lib/auth";
import { env } from "@/lib/env";
import {
  parseCurrency,
  WALLET_CURRENCY_COOKIE,
} from "@/lib/pricing/currency";

export async function GET(request: NextRequest) {
  const caller = await resolveCaller(request);
  if (!caller) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const [ugxWallet, kesWallet] = await Promise.all([
    prisma.momoCredits.findUnique({
      where: { orgId: caller.orgId },
      select: { topUpBalanceUgx: true },
    }),
    prisma.kesWallet.findUnique({
      where: { orgId: caller.orgId },
      select: { balance: true },
    }),
  ]);
  return NextResponse.json({
    ugx: ugxWallet?.topUpBalanceUgx ?? 0,
    kes: kesWallet?.balance ?? 0,
    mpesaEnabled: env.MPESA_ENABLED,
    selectedCurrency:
      parseCurrency(request.cookies.get(WALLET_CURRENCY_COOKIE)?.value) ??
      "UGX",
  });
}
