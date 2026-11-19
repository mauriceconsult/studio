import assert from "node:assert/strict";
import test, { before } from "node:test";

process.env.SKIP_ENV_VALIDATION = "true";
process.env.PRICING_USD_UGX = "5000";
process.env.KES_PER_USD = "136.5";
process.env.PRICING_MOMO_PAYMENT_FEE = "0.03";
process.env.PRICING_POLAR_PAYMENT_FEE = "0.04";
process.env.PRICING_SONG_COST_PER_SECOND_USD = "0.0003";
process.env.PRICING_IMAGE_COST_PER_MEGAPIXEL_USD = "0.003";
process.env.PRICING_SONG_MULTIPLE = "3";
process.env.PRICING_IMAGE_MULTIPLE = "3";
process.env.PRICING_CLIP_MULTIPLE = "2";
process.env.PRICING_POLAR_MIN_PURCHASE_USD = "10";
process.env.CLIP_FAL_PRICE_PER_SECOND_480P = "0.04";
process.env.CLIP_FAL_PRICE_PER_SECOND_580P = "0.06";
process.env.CLIP_FAL_PRICE_PER_SECOND_720P = "0.08";

let quoteSong: typeof import("./quote").quoteSong;
let toPublicQuote: typeof import("./quote").toPublicQuote;
let normalizeKenyanPhone: typeof import("../payments/phone").normalizeKenyanPhone;
let mapDarajaStkResultCode: typeof import("../payments/daraja").mapDarajaStkResultCode;

before(async () => {
  ({ quoteSong, toPublicQuote } = await import("./quote"));
  ({ normalizeKenyanPhone } = await import("../payments/phone"));
  ({ mapDarajaStkResultCode } = await import("../payments/daraja"));
});

test("normalizes Kenyan 07xx, 01xx, and +254 phone numbers", () => {
  assert.equal(normalizeKenyanPhone("0712345678"), "254712345678");
  assert.equal(normalizeKenyanPhone("0112345678"), "254112345678");
  assert.equal(normalizeKenyanPhone("+254712345678"), "254712345678");
  assert.throws(() => normalizeKenyanPhone("071234"), /valid Kenyan mobile/);
});

test("quotes the same USD cost independently in UGX and KES", () => {
  const ugx = quoteSong(10, "momo", false, "UGX");
  const kes = quoteSong(10, "mpesa", false, "KES");

  assert.equal(ugx.currency, "UGX");
  assert.equal(kes.currency, "KES");
  assert.equal(ugx.reservedAmount, ugx.priceUgx);
  assert.equal(kes.reservedAmount, kes.priceKes);
  assert.equal(ugx.priceUgx % 100, 0);
  assert.equal(kes.priceKes % 10, 0);
  assert.equal(toPublicQuote(kes).currency, "KES");
  assert.equal("costUsd" in toPublicQuote(kes), false);
});

test("maps Daraja terminal result codes to explicit statuses", () => {
  assert.equal(mapDarajaStkResultCode(0), "successful");
  assert.equal(mapDarajaStkResultCode(1032), "cancelled");
  assert.equal(mapDarajaStkResultCode(2001), "wrong_pin");
  assert.equal(mapDarajaStkResultCode(1037), "timeout");
  assert.equal(mapDarajaStkResultCode(1), "insufficient_funds");
  assert.equal(mapDarajaStkResultCode(undefined), "pending");
});
