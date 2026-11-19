"use client";

import type { Currency } from "./quote";
import { WALLET_CURRENCY_COOKIE, parseCurrency } from "./currency";

export function selectedWalletCurrency(): Currency | undefined {
  const pair = document.cookie
    .split("; ")
    .find((entry) => entry.startsWith(`${WALLET_CURRENCY_COOKIE}=`));
  return parseCurrency(pair?.split("=")[1]) ?? undefined;
}

export function saveWalletCurrency(currency: Currency): void {
  document.cookie = `${WALLET_CURRENCY_COOKIE}=${currency}; Path=/; Max-Age=31536000; SameSite=Lax`;
}
