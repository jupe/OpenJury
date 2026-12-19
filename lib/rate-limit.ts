// A small in-memory sliding window, per server instance: enough to slow down
// guessing or flooding, not a distributed quota.
const attempts = new Map<string, number[]>();

/** Records an attempt for key and reports whether it exceeds max within windowMs. */
export function rateLimited(key: string, max: number, windowMs: number, now = Date.now()) {
  const recent = (attempts.get(key) ?? []).filter((at) => now - at < windowMs);
  recent.push(now);
  attempts.set(key, recent);
  if (attempts.size > 10_000) {
    for (const [entry, times] of attempts) if (times.every((at) => now - at >= windowMs)) attempts.delete(entry);
  }
  return recent.length > max;
}

/** Test hook: forget earlier attempts. */
export function resetRateLimits() {
  attempts.clear();
}

/** The connecting address: the ingress proxy appends it last; earlier entries come from the client. */
export function clientAddress(request: Request) {
  const forwarded = request.headers.get("x-forwarded-for")?.split(",").map((part) => part.trim()).filter(Boolean);
  return forwarded?.at(-1) || request.headers.get("x-real-ip") || "unknown";
}
