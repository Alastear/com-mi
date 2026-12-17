import { request } from "node:https";
import { fill, getDictionary } from "@/lib/i18n/dictionaries";
import { isOrderCode } from "@/lib/orders/code";
import { failure, type Outcome } from "../outbox/policy";
import { webhookPath, type DiscordConfig, type Target } from "./target";

export type DiscordResult = { outcome: Outcome; cooldown?: number; global?: boolean };
type Reply = { status: number; headers: Headers; body: string };
export type Post = (path: string, payload: string) => Promise<Reply>;

// The token is part of the path. Keep it out of Next's fetch cache, request logs and errors.
// Node's HTTPS client makes one request to this fixed origin and never follows redirects.
const post: Post = (path, payload) => new Promise((resolve, reject) => {
  const req = request({
    hostname: "discord.com", method: "POST", path, signal: AbortSignal.timeout(8_000),
    headers: { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(payload) },
  }, response => {
    let body = "";
    response.setEncoding("utf8");
    response.on("data", chunk => {
      body += chunk;
      if (body.length > 65536) response.destroy(new Error("Oversized response"));
    });
    response.on("error", reject);
    response.on("end", () => {
      const headers = new Headers();
      for (const [k, v] of Object.entries(response.headers)) if (typeof v === "string") headers.set(k, v);
      resolve({ status: response.statusCode ?? 0, headers, body });
    });
  });
  req.on("error", reject);
  req.end(payload);
});

function seconds(value: unknown) {
  if (typeof value !== "number" && typeof value !== "string") return 0;
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.min(31_536_000, Math.ceil(n)) : 0;
}

/** Discord has no documented idempotency key for Execute Webhook. Only a definite
 * rate-limit rejection is retried; an ambiguous POST is held for review. */
export async function sendDiscord(config: DiscordConfig, target: Target, locale: string, code: string | null,
  attempt: number, transport: Post = post): Promise<DiscordResult> {
  const path = webhookPath(config, target);
  if (!path || (code !== null && !isOrderCode(code))) return { outcome: failure("configuration", attempt) };
  if (config.mode === "sandbox") return { outcome: { status: "simulated" } };
  const t = getDictionary(locale === "en" ? "en" : "th").discord;
  const content = code === null ? t.testMessage : `${fill(t.request, { code })}\n<${config.origin}/orders/${code}>`;
  try {
    const { status, headers, body } = await transport(path, JSON.stringify({ content, allowed_mentions: { parse: [] }, flags: 4 }));
    let data;
    try { data = JSON.parse(body); } catch { /* Status and headers still apply. */ }
    const cooldown = headers.get("x-ratelimit-remaining") === "0" ? seconds(headers.get("x-ratelimit-reset-after")) : 0;
    if (status === 429) {
      const retry = headers.get("retry-after");
      const header = retry && !Number.isFinite(Number(retry)) ? seconds((Date.parse(retry) - Date.now()) / 1000) : seconds(retry);
      const wait = Math.max(1, cooldown, header, seconds(data?.retry_after));
      return { outcome: failure("rate_limited", attempt, String(wait)), cooldown: wait,
        global: data?.global === true || headers.get("x-ratelimit-global") === "true" || headers.get("x-ratelimit-scope") === "global" };
    }
    if ([401, 403, 404].includes(status)) return { outcome: { status: "suppressed", code: "disconnected" }, cooldown };
    if (status === 200 && typeof data?.id === "string" && /^\d+$/.test(data.id)) return { outcome: { status: "sent" }, cooldown };
    if (status >= 300 && status < 500 && status !== 408) return { outcome: failure("rejected", attempt), cooldown };
    return { outcome: { status: "dead", code: status >= 500 ? "provider_unavailable" : "invalid_response", uncertain: true }, cooldown };
  } catch (error) {
    const timeout = error instanceof Error && ["TimeoutError", "AbortError"].includes(error.name);
    return { outcome: { status: "dead", code: timeout ? "timeout" : "network", uncertain: true } };
  }
}
