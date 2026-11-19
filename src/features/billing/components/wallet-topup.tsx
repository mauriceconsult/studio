"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { normalizeKenyanPhone } from "@/lib/payments/phone";
import { saveWalletCurrency } from "@/lib/pricing/wallet-currency-client";

type Currency = "UGX" | "KES";
type TopUpStatus =
  | "pending"
  | "successful"
  | "failed"
  | "cancelled"
  | "wrong_pin"
  | "timeout"
  | "insufficient_funds"
  | "review";

interface WalletInfo {
  ugx: number;
  kes: number;
  mpesaEnabled: boolean;
  selectedCurrency: Currency;
}

interface PaymentAttempt {
  id: string;
  status: TopUpStatus;
  amount: number;
  currency: Currency;
  resultDescription: string | null;
  resultCode?: string | null;
  receipt: string | null;
}

const FAILURE_MESSAGES: Record<string, string> = {
  "1032": "You cancelled the M-Pesa request.",
  "2001": "The M-Pesa PIN was incorrect. Try again with the correct PIN.",
  "1037": "The M-Pesa request timed out. Check your phone and try again.",
  "1": "There are insufficient M-Pesa funds for this top-up.",
};

export function WalletTopUp() {
  const [currency, setCurrency] = useState<Currency>("UGX");
  const [phone, setPhone] = useState("");
  const [amount, setAmount] = useState("");
  const [wallet, setWallet] = useState<WalletInfo | null>(null);
  const [attempt, setAttempt] = useState<PaymentAttempt | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    fetch("/api/wallet")
      .then(async (response) => {
        if (!response.ok) throw new Error("Could not load wallet balances");
        const balances = (await response.json()) as WalletInfo;
        setWallet(balances);
        setCurrency(balances.selectedCurrency);
      })
      .catch((error: unknown) => {
        setMessage(error instanceof Error ? error.message : "Could not load wallet balances");
      });
  }, []);

  const attemptId = attempt?.id;
  const attemptStatus = attempt?.status;
  useEffect(() => {
    if (!attemptId || attemptStatus !== "pending") return;
    let active = true;
    const timer = window.setInterval(async () => {
      try {
        const response = await fetch(`/api/wallet/topups?id=${encodeURIComponent(attemptId)}`);
        if (!response.ok) throw new Error("Could not check payment status");
        const latest = (await response.json()) as PaymentAttempt;
        if (!active) return;
        setAttempt(latest);
        if (latest.status === "successful") {
          const balances = await fetch("/api/wallet");
          if (balances.ok) setWallet((await balances.json()) as WalletInfo);
          setMessage(`Top-up successful${latest.receipt ? ` (receipt ${latest.receipt})` : ""}.`);
          window.clearInterval(timer);
        } else if (latest.status !== "pending") {
          setMessage(
            latest.resultDescription ??
              FAILURE_MESSAGES[latest.resultCode ?? ""] ??
              `Top-up ${latest.status}. Please try again.`,
          );
          window.clearInterval(timer);
        }
      } catch (error) {
        if (active) setMessage(error instanceof Error ? error.message : "Could not check payment status");
      }
    }, 2500);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [attemptId, attemptStatus]);

  async function submit() {
    setMessage(null);
    let normalizedPhone: string;
    try {
      normalizedPhone = currency === "KES"
        ? normalizeKenyanPhone(phone)
        : phone.trim();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Enter a valid phone number");
      return;
    }

    const numericAmount = Number(amount);
    if (!Number.isSafeInteger(numericAmount) || numericAmount < 1) {
      setMessage(`Enter a positive whole ${currency} amount.`);
      return;
    }
    if (currency === "UGX" && !/^\+?\d{9,13}$/.test(normalizedPhone)) {
      setMessage("Enter a valid MTN phone number.");
      return;
    }

    setSubmitting(true);
    try {
      const response = await fetch("/api/wallet/topups", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          provider: currency === "KES" ? "MPESA" : "MTN",
          amount: numericAmount,
          phone: normalizedPhone,
        }),
      });
      const result = (await response.json()) as {
        id?: string;
        error?: string;
        customerMessage?: string;
      };
      if (!response.ok || !result.id) throw new Error(result.error ?? "Could not start top-up");
      setAttempt({
        id: result.id,
        status: "pending",
        amount: numericAmount,
        currency,
        resultDescription: null,
        receipt: null,
      });
      setMessage(result.customerMessage ?? "Approve the payment request on your phone.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Could not start top-up");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <main className="mx-auto w-full max-w-2xl space-y-6 p-6">
      <div className="flex items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold">Wallet top-up</h1>
          <p className="mt-1 text-sm text-muted-foreground">UGX and KES balances are separate. No currency conversion is applied.</p>
        </div>
        <Link href="/" className="text-sm underline">Back to Studio</Link>
      </div>

      <section className="grid grid-cols-2 gap-3">
        <div className="rounded-lg border p-4">
          <p className="text-xs text-muted-foreground">UGX balance</p>
          <p className="mt-1 text-xl font-semibold">
            {wallet ? `${wallet.ugx.toLocaleString()} UGX` : "Loading…"}
          </p>
        </div>
        <div className="rounded-lg border p-4">
          <p className="text-xs text-muted-foreground">KES balance</p>
          <p className="mt-1 text-xl font-semibold">
            {wallet ? `${wallet.kes.toLocaleString()} KES` : "Loading…"}
          </p>
        </div>
      </section>

      <section className="space-y-4 rounded-lg border p-5">
        <label className="block space-y-1 text-sm">
          <span>Payment provider</span>
          <select
            value={currency}
            onChange={(event) => {
              const next = event.target.value as Currency;
              setCurrency(next);
              saveWalletCurrency(next);
              setMessage(null);
            }}
            className="h-10 w-full rounded-md border bg-background px-3"
          >
            <option value="UGX">MTN Mobile Money — UGX</option>
            <option value="KES" disabled={!wallet?.mpesaEnabled}>M-Pesa — KES{!wallet?.mpesaEnabled ? " (not enabled)" : ""}</option>
          </select>
        </label>

        {currency === "KES" && !wallet?.mpesaEnabled && (
          <p className="text-sm text-amber-700">M-Pesa top-ups will be available when MPESA_ENABLED is turned on for a live Kenyan shortcode.</p>
        )}

        <label className="block space-y-1 text-sm">
          <span>{currency === "KES" ? "Kenyan phone number" : "MTN phone number"}</span>
          <input
            value={phone}
            onChange={(event) => setPhone(event.target.value)}
            placeholder={currency === "KES" ? "07xx, 01xx, or +254…" : "Phone number"}
            className="h-10 w-full rounded-md border bg-background px-3"
            autoComplete="tel"
          />
        </label>
        <label className="block space-y-1 text-sm">
          <span>Amount ({currency})</span>
          <input
            type="number"
            min={1}
            step={currency === "KES" ? 1 : 100}
            value={amount}
            onChange={(event) => setAmount(event.target.value)}
            className="h-10 w-full rounded-md border bg-background px-3"
          />
        </label>
        <button
          disabled={submitting || attempt?.status === "pending" || (currency === "KES" && !wallet?.mpesaEnabled)}
          onClick={submit}
          className="h-10 rounded-md bg-foreground px-4 text-sm font-medium text-background disabled:opacity-50"
        >
          {submitting ? "Starting…" : attempt?.status === "pending" ? "Waiting for payment…" : "Top up wallet"}
        </button>
        {message && <p role="status" className="text-sm">{message}</p>}
      </section>
    </main>
  );
}
