import { PRICING, type Resolution } from "./config";

export type Rail = "momo" | "mpesa" | "polar";
export type Currency = "UGX" | "KES";
export type Product = "song" | "image" | "clip";

export interface Quote {
  costUsd: number;
  costMicroUsd: number;
  costUgx: number;
  priceUgx: number;
  priceKes: number;
  currency: Currency;
  reservedAmount: number;
  priceUsd: number;
  priceUsdCents: number;
  rail: Rail;
  polarMinimumPurchaseUsd: number;
}

export interface PublicQuote {
  priceUgx: number;
  priceKes: number;
  currency: Currency;
  reservedAmount: number;
  priceUsd: number;
  rail: Rail;
  polarMinimumPurchaseUsd: number;
}

export function toPublicQuote(quote: Quote): PublicQuote {
  return {
    priceUgx: quote.priceUgx,
    priceKes: quote.priceKes,
    currency: quote.currency,
    reservedAmount: quote.reservedAmount,
    priceUsd: quote.priceUsd,
    rail: quote.rail,
    polarMinimumPurchaseUsd: quote.polarMinimumPurchaseUsd,
  };
}

function make(
  costUsd: number,
  product: Product,
  rail: Rail,
  currency: Currency = rail === "mpesa" ? "KES" : "UGX",
): Quote {
  if (!Number.isFinite(costUsd) || costUsd < 0) {
    throw new RangeError("Provider cost must be a finite, non-negative amount");
  }
  const fee = PRICING.paymentFee[rail];
  const multiple = PRICING.multiple[product];
  const grossUsd = (costUsd * multiple) / (1 - fee);
  const costUgx = costUsd * PRICING.usdToUgx;
  const priceUsdCents = Math.ceil(grossUsd * 100);
  const priceUgx =
    Math.ceil(
      (costUgx * multiple) /
        (1 - fee) /
        PRICING.roundUpToUgx,
    ) * PRICING.roundUpToUgx;
  const priceKes =
    Math.ceil(
      (costUsd *
        PRICING.kesPerUsd *
        multiple /
        (1 - fee)) /
        PRICING.roundUpToKes,
    ) * PRICING.roundUpToKes;
  const reservedAmount = currency === "KES" ? priceKes : priceUgx;

  return {
    costUsd,
    costMicroUsd: Math.round(costUsd * 1_000_000),
    costUgx: Math.round(costUgx),
    priceUgx,
    priceKes,
    currency,
    reservedAmount,
    priceUsd: priceUsdCents / 100,
    priceUsdCents,
    rail,
    polarMinimumPurchaseUsd: PRICING.minPolarPurchaseUsd,
  };
}

export function quoteSong(
  seconds: number,
  rail: Rail,
  thinking = false,
  currency?: Currency,
) {
  if (!Number.isFinite(seconds) || seconds <= 0) {
    throw new RangeError("Song duration must be finite and positive");
  }
  return make(
    seconds * PRICING.providerCostUsd.songPerSecond * (thinking ? 2 : 1),
    "song",
    rail,
    currency,
  );
}

export function quoteImage(
  count: number,
  rail: Rail,
  width = 1920,
  height = 1080,
  currency?: Currency,
) {
  if (!Number.isInteger(count) || count <= 0) {
    throw new RangeError("Image count must be a positive integer");
  }
  if (
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    width <= 0 ||
    height <= 0
  ) {
    throw new RangeError("Image dimensions must be positive integers");
  }
  const megapixels = Math.ceil((width * height) / 1_000_000);
  return make(
    count * megapixels * PRICING.providerCostUsd.imagePerMegapixel,
    "image",
    rail,
    currency,
  );
}

export function quoteClip(
  seconds: number,
  resolution: Resolution,
  rail: Rail,
  currency?: Currency,
) {
  if (!Number.isFinite(seconds) || seconds <= 0) {
    throw new RangeError("Clip duration must be finite and positive");
  }
  return make(
    seconds * PRICING.providerCostUsd.clipPerSecond[resolution],
    "clip",
    rail,
    currency,
  );
}
