import { prisma } from "@/lib/db";
import { creditWalletAmount } from "@/lib/billing/wallet";
import {
  mapDarajaStkResultCode,
  type DarajaStkQueryResponse,
} from "@/lib/payments/daraja";

const RESULT_DESCRIPTIONS: Record<string, string> = {
  "0": "Payment successful",
  "1032": "Payment cancelled by the customer",
  "2001": "Incorrect M-Pesa PIN",
  "1037": "M-Pesa request timed out",
  "1": "Insufficient M-Pesa funds",
};

export async function settleWalletTopUp(id: string): Promise<void> {
  await prisma.$transaction(async (tx) => {
    const topUp = await tx.walletTopUp.findUnique({ where: { id } });
    if (!topUp || topUp.status !== "pending") return;

    const claimed = await tx.walletTopUp.updateMany({
      where: { id, status: "pending" },
      data: { status: "successful", resultCode: "0" },
    });
    if (claimed.count === 0) return;

    await creditWalletAmount(tx, topUp.orgId, topUp.currency, topUp.amount);
    await tx.walletTransaction.create({
      data: {
        orgId: topUp.orgId,
        currency: topUp.currency,
        amount: topUp.amount,
        kind: "topup",
        idempotencyKey: `topup:${topUp.id}`,
      },
    });
  });
}

export async function failWalletTopUp(
  id: string,
  status:
    | "failed"
    | "cancelled"
    | "wrong_pin"
    | "timeout"
    | "insufficient_funds",
  resultCode?: string | number,
  description?: string,
): Promise<void> {
  await prisma.walletTopUp.updateMany({
    where: { id, status: "pending" },
    data: {
      status,
      resultCode: resultCode === undefined ? null : String(resultCode),
      resultDescription: (description ?? "").slice(0, 500) || null,
    },
  });
}

export async function reconcileDarajaWalletTopUp(
  id: string,
  result: DarajaStkQueryResponse,
): Promise<void> {
  const mapped = mapDarajaStkResultCode(result.ResultCode);
  if (mapped === "pending") return;
  if (mapped === "successful") {
    await prisma.$transaction(async (tx) => {
      const topUp = await tx.walletTopUp.findUnique({ where: { id } });
      if (!topUp || topUp.status !== "pending") return;

      if (result.Amount !== undefined && Number(result.Amount) !== topUp.amount) {
        await tx.walletTopUp.updateMany({
          where: { id, status: "pending" },
          data: {
            status: "review",
            resultCode: String(result.ResultCode),
            resultDescription: "Daraja-confirmed amount did not match the order",
          },
        });
        console.error("[wallet-topup] Daraja amount mismatch", {
          topUpId: id,
          expected: topUp.amount,
          received: result.Amount,
        });
        return;
      }

      const claimed = await tx.walletTopUp.updateMany({
        where: { id, status: "pending" },
        data: {
          status: "successful",
          resultCode: String(result.ResultCode),
          receipt: result.MpesaReceiptNumber ?? null,
          resultDescription: result.ResultDesc?.slice(0, 500) ?? null,
        },
      });
      if (claimed.count === 0) return;

      await creditWalletAmount(tx, topUp.orgId, topUp.currency, topUp.amount);
      await tx.walletTransaction.create({
        data: {
          orgId: topUp.orgId,
          currency: topUp.currency,
          amount: topUp.amount,
          kind: "topup",
          idempotencyKey: `topup:${topUp.id}`,
        },
      });
    });
    return;
  }

  const code = String(result.ResultCode);
  await failWalletTopUp(
    id,
    mapped === "cancelled"
      ? "cancelled"
      : mapped === "wrong_pin"
        ? "wrong_pin"
        : mapped === "timeout"
          ? "timeout"
          : mapped === "insufficient_funds"
            ? "insufficient_funds"
            : "failed",
    result.ResultCode,
    RESULT_DESCRIPTIONS[code] ?? result.ResultDesc ?? "M-Pesa payment failed",
  );
}
