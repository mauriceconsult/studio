import type { Prisma } from "@/generated/prisma/client";
import type { Currency } from "@/lib/pricing/quote";

type WalletTransaction = Prisma.TransactionClient;

export async function reserveWalletAmount(
  tx: WalletTransaction,
  orgId: string,
  currency: Currency,
  amount: number,
): Promise<boolean> {
  if (!Number.isSafeInteger(amount) || amount < 1) {
    throw new RangeError("Wallet reservation must be a positive whole amount");
  }

  if (currency === "KES") {
    const result = await tx.kesWallet.updateMany({
      where: { orgId, balance: { gte: amount } },
      data: { balance: { decrement: amount } },
    });
    return result.count > 0;
  }

  const result = await tx.momoCredits.updateMany({
    where: { orgId, topUpBalanceUgx: { gte: amount } },
    data: { topUpBalanceUgx: { decrement: amount } },
  });
  return result.count > 0;
}

export async function refundWalletAmount(
  tx: WalletTransaction,
  orgId: string,
  currency: Currency,
  amount: number,
): Promise<void> {
  if (!Number.isSafeInteger(amount) || amount < 1) {
    throw new RangeError("Wallet refund must be a positive whole amount");
  }

  if (currency === "KES") {
    await tx.kesWallet.upsert({
      where: { orgId },
      create: { orgId, balance: amount },
      update: { balance: { increment: amount } },
    });
    return;
  }

  const result = await tx.momoCredits.updateMany({
    where: { orgId },
    data: { topUpBalanceUgx: { increment: amount } },
  });
  if (result.count === 0) {
    throw new Error("Could not refund the reserved UGX wallet amount");
  }
}

export async function creditWalletAmount(
  tx: WalletTransaction,
  orgId: string,
  currency: Currency,
  amount: number,
): Promise<void> {
  if (!Number.isSafeInteger(amount) || amount < 1) {
    throw new RangeError("Wallet credit must be a positive whole amount");
  }

  if (currency === "KES") {
    await tx.kesWallet.upsert({
      where: { orgId },
      create: { orgId, balance: amount },
      update: { balance: { increment: amount } },
    });
    return;
  }

  const result = await tx.momoCredits.updateMany({
    where: { orgId },
    data: { topUpBalanceUgx: { increment: amount } },
  });
  if (result.count === 0) {
    throw new Error("UGX wallet is not available for this organization");
  }
}
