export function normalizeKenyanPhone(phone: string): string {
  const digits = phone.replace(/[\s()+-]/g, "");
  const normalized = digits.startsWith("0")
    ? `254${digits.slice(1)}`
    : digits.startsWith("254")
      ? digits
      : `254${digits}`;
  if (!/^254[17]\d{8}$/.test(normalized)) {
    throw new Error("Enter a valid Kenyan mobile number (07xx or 01xx)");
  }
  return normalized;
}

export function lastFourPhoneDigits(phone: string): string {
  return phone.replace(/\D/g, "").slice(-4);
}
