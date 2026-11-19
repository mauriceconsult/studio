"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import type { Currency } from "@/lib/pricing/quote";
import { saveWalletCurrency } from "@/lib/pricing/wallet-currency-client";

const stats = [
  { label: "Audios generated", value: "1,284", delta: "↑ 12% this week" },
  { label: "Voices cloned", value: "38", delta: "↑ 3 new" },
  { label: "Courses created", value: "14", delta: "↑ 2 this month" },
  { label: "Videos rendered", value: "57", delta: "↑ 8 this week" },
  { label: "Articles generated", value: "1,024", delta: "↑ 20% this week" },
  { label: "Images generated", value: "892", delta: "↑ 15% this week" },

];

export function DashboardHeader() {
  const [wallet, setWallet] = useState<{
    ugx: number;
    kes: number;
    selectedCurrency: Currency;
  } | null>(null);
  const [currency, setCurrency] = useState<Currency>("UGX");
  const [walletError, setWalletError] = useState(false);

  useEffect(() => {
    fetch("/api/wallet")
      .then(async (response) => {
        if (!response.ok) throw new Error("Could not load wallet balances");
        const balances = (await response.json()) as {
          ugx: number;
          kes: number;
          selectedCurrency: Currency;
        };
        setWallet(balances);
        setCurrency(balances.selectedCurrency);
      })
      .catch(() => setWalletError(true));
  }, []);

  return (
    <div className="space-y-6">
      {/* Title row */}
      <div className="flex items-start justify-between gap-4 flex-wrap">
        <div>
          <h1 className="text-2xl font-medium text-foreground">Studio</h1>
          <p className="text-sm text-muted-foreground mt-1">
            Your speeches, texts, voices, images, courses &amp; videos — all in one place.
          </p>
        </div>
        <div className="flex items-center gap-2 text-xs px-3 py-1.5 rounded-md border border-border bg-muted text-muted-foreground">
          <span className="w-2 h-2 rounded-full bg-emerald-500 inline-block" />
          All systems operational
        </div>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border px-4 py-3">
        <div className="flex flex-wrap gap-x-6 gap-y-2 text-sm">
          <span>
            {walletError
              ? "UGX balance unavailable"
              : wallet
                ? `${wallet.ugx.toLocaleString()} UGX`
                : "Loading UGX…"}
          </span>
          <span>
            {walletError
              ? "KES balance unavailable"
              : wallet
                ? `${wallet.kes.toLocaleString()} KES`
                : "Loading KES…"}
          </span>
        </div>
        <div className="flex items-center gap-3">
          <label className="flex items-center gap-2 text-xs text-muted-foreground">
            Price in
            <select
              value={currency}
              onChange={(event) => {
                const next = event.target.value as Currency;
                setCurrency(next);
                saveWalletCurrency(next);
              }}
              className="h-8 rounded-md border bg-background px-2 text-foreground"
            >
              <option value="UGX">UGX</option>
              <option value="KES">KES</option>
            </select>
          </label>
          <Link href="/wallet" className="text-sm font-medium underline underline-offset-4">
            Top up wallet
          </Link>
        </div>
      </div>

      {/* Stats */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        {stats.map((s) => (
          <div key={s.label} className="bg-muted rounded-lg p-4">
            <p className="text-xs text-muted-foreground mb-1.5">{s.label}</p>
            <p className="text-2xl font-medium font-mono">{s.value}</p>
            <p className="text-xs text-emerald-600 mt-1">{s.delta}</p>
          </div>
        ))}
      </div>
    </div>
  );
}
