import { createHmac } from "node:crypto";
import type { Mode } from "@/lib/notifications/outbox/policy";

// Stable across Resend retries. No OTP, address, or URL is stored in the event.
export function confirmationCode(entry: string, mode: Mode, secret = process.env.BETTER_AUTH_SECRET) {
  if (mode === "sandbox") return "00000000";
  if (!secret) return null;
  const mac = createHmac("sha256", secret).update(`waitlist-email-v1:${entry}`).digest();
  return String(mac.readUInt32BE() % 100_000_000).padStart(8, "0");
}

export type WaitlistMail = { kind: "waitlist_confirm" | "waitlist_invited"; entry: string; expires: string };
