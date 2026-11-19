import type { Currency, Rail } from "./quote";

export const WALLET_CURRENCY_COOKIE = "studio-wallet-currency";

export function parseCurrency(value: string | null | undefined): Currency | null {
  return value === "UGX" || value === "KES" ? value : null;
}

export function railForCurrency(currency: Currency): Rail {
  return currency === "KES" ? "mpesa" : "momo";
}

export function currencyForRail(rail: Rail): Currency {
  return rail === "mpesa" ? "KES" : "UGX";
}
