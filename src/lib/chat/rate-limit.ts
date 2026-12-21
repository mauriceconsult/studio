const WINDOW_MS = 60_000;
const MAX_REQUESTS_PER_WINDOW = 20;

type RateLimitEntry = { count: number; resetAt: number };
const requestsByUser = new Map<string, RateLimitEntry>();

export function checkChatRateLimit(
  userId: string,
  now = Date.now(),
): { allowed: boolean; retryAfterSeconds: number } {
  const existing = requestsByUser.get(userId);
  if (existing && existing.resetAt > now) {
    if (existing.count >= MAX_REQUESTS_PER_WINDOW) {
      return {
        allowed: false,
        retryAfterSeconds: Math.max(1, Math.ceil((existing.resetAt - now) / 1000)),
      };
    }

    existing.count += 1;
    return { allowed: true, retryAfterSeconds: 0 };
  }

  if (requestsByUser.size >= 10_000) {
    for (const [key, entry] of requestsByUser) {
      if (entry.resetAt <= now) requestsByUser.delete(key);
    }
    if (requestsByUser.size >= 10_000) {
      const oldestUserId = requestsByUser.keys().next().value;
      if (oldestUserId) requestsByUser.delete(oldestUserId);
    }
  }

  requestsByUser.set(userId, {
    count: 1,
    resetAt: now + WINDOW_MS,
  });
  return { allowed: true, retryAfterSeconds: 0 };
}
