export type UpstreamChatError = {
  access: "billing_required" | "insufficient_credit" | "owner_not_found" | "rate_limited" |
    "reservation_conflict" | "provider_error" | "service_unavailable";
  retryable: boolean;
  message?: string;
  retryAfter?: string;
};

export function mapUpstreamChatError(status: number, code: string | undefined, retryAfter: string | null): UpstreamChatError {
  if (status === 402 && code === "billing_required") return { access: "billing_required", retryable: false };
  if (status === 402 && code === "insufficient_credit") return { access: "insufficient_credit", retryable: false };
  if (status === 404 && code === "user_not_found") return { access: "owner_not_found", retryable: false };
  if (status === 429 && code === "rate_limited") {
    return {
      access: "rate_limited",
      retryable: true,
      ...(retryAfter && /^\d+$/.test(retryAfter) ? { retryAfter } : {}),
    };
  }
  if (status === 409 && code === "reservation_conflict") {
    return { access: "reservation_conflict", retryable: false, message: "This message is already being processed." };
  }
  if (status === 502 && code === "provider_error") {
    return { access: "provider_error", retryable: true, message: "The chat provider failed. Please try again." };
  }
  if (status === 503 && code === "manager_unavailable") {
    return { access: "service_unavailable", retryable: true };
  }
  console.error("[chat-access] Unexpected upstream error", status);
  return { access: "service_unavailable", retryable: true };
}
