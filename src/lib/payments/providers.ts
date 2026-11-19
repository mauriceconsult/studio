import type { Currency } from "@/lib/pricing/quote";
import { env } from "@/lib/env";
export { lastFourPhoneDigits, normalizeKenyanPhone } from "./phone";

export const PAYMENT_PROVIDERS_BY_COUNTRY = {
  UG: { currency: "UGX", provider: "MTN" },
  KE: { currency: "KES", provider: "MPESA" },
} as const satisfies Record<
  string,
  { currency: Currency; provider: "MTN" | "MPESA" }
>;

export const PAYMENT_PROVIDERS_BY_CURRENCY = {
  UGX: { country: "UG", provider: "MTN" },
  KES: { country: "KE", provider: "MPESA" },
} as const satisfies Record<
  Currency,
  { country: string; provider: "MTN" | "MPESA" }
>;

export function providerForCurrency(currency: Currency) {
  return PAYMENT_PROVIDERS_BY_CURRENCY[currency].provider;
}

export function currencyForProvider(provider: "MTN" | "MPESA"): Currency {
  return provider === "MTN" ? "UGX" : "KES";
}

export function isPaymentProviderEnabled(provider: "MTN" | "MPESA"): boolean {
  return provider === "MTN" || env.MPESA_ENABLED;
}
