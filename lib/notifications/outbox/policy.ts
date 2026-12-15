export type Mode = "sandbox" | "resend";

/** Independent of the 13 public capabilities. Neither a deploy nor a migration enables this pilot. */
export function outboxMode(env = process.env): Mode | null {
  if (env.NOTIFICATION_OUTBOX === "sandbox" && ["development", "staging"].includes(env.APP_ENV ?? "")
    && env.VERCEL_ENV !== "production") return "sandbox";
  if (env.NOTIFICATION_OUTBOX === "resend" && env.APP_ENV === "production"
    && (!env.VERCEL_ENV || env.VERCEL_ENV === "production")) return "resend";
  return null;
}

export const MAX_ATTEMPTS = 5;
export const MAX_REQUEUES = 3;
export type Failure = "rate_limited" | "network" | "timeout" | "provider_unavailable" | "in_progress"
  | "rejected" | "configuration" | "payload_conflict" | "invalid_response";
export type Outcome =
  | { status: "sent" | "simulated" }
  | { status: "suppressed"; code: "no_access" | "invalid_recipient" }
  | { status: "retry" | "dead"; code: Failure | "window_closed" | "lease_expired"; uncertain?: boolean; delay?: number };

export function failure(code: Failure, attempt: number, retryAfter?: string | null): Outcome {
  const uncertain = ["timeout", "network", "provider_unavailable", "invalid_response", "in_progress", "payload_conflict"].includes(code);
  if (attempt >= MAX_ATTEMPTS || ["configuration", "rejected", "payload_conflict"].includes(code)) {
    return { status: "dead", code, uncertain };
  }
  const seconds = retryAfter?.trim();
  const minimum = !seconds ? 0 : /^\d+$/.test(seconds) ? Number(seconds)
    : Math.ceil((Date.parse(seconds) - Date.now()) / 1000) || 0;
  // Don't shorten a provider cooldown. Excessive or nonsensical waits need operator review.
  if (minimum > 86400) return { status: "dead", code, uncertain };
  const base = 30 * 2 ** (attempt - 1);
  return { status: "retry", code, uncertain, delay: Math.max(minimum, base) + Math.floor(Math.random() * base / 2) };
}
