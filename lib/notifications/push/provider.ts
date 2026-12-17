import { lookup } from "node:dns";
import { request } from "node:https";
import ipaddr from "ipaddr.js";
import { generateRequestDetails, type RequestDetails } from "web-push";
import { DELIVERY_ID, failure, type Outcome } from "../outbox/policy";
import { openPush, type PushConfig, type Target } from "./target";

type Reply = { status: number; retryAfter?: string };
export type PushPost = (details: RequestDetails) => Promise<Reply>;

export function publicAddress(address: string) {
  const ip = ipaddr.parse(address);
  return ip.range() === "unicast" && (ip.kind() === "ipv4" || (ip.toByteArray()[0] & 0xe0) === 0x20);
}

// Use the validated origin and checked DNS results for the actual TLS socket.
// No proxy, redirect, connection reuse, Next fetch cache, response body or endpoint logs.
const post: PushPost = ({ endpoint, headers, body }) => new Promise((resolve, reject) => {
  const { hostname, pathname } = new URL(endpoint);
  const req = request({
    method: "POST", hostname, path: pathname, headers, agent: false,
    signal: AbortSignal.timeout(8_000),
    lookup(host, options, done) {
      lookup(host, { family: options.family, all: true }, (err, ips) => {
        if (err) return done(err, "", 0);
        if (!ips.length || !ips.every(ip => publicAddress(ip.address))) return done(new Error("Invalid push destination"), "", 0);
        if (options.all) return done(null, ips);
        done(null, ips[0].address, ips[0].family);
      });
    },
  }, response => {
    resolve({ status: response.statusCode ?? 0, retryAfter: response.headers["retry-after"] });
    response.destroy();
  });
  req.on("error", reject);
  req.end(body);
});

export async function sendPush(config: PushConfig, target: Target, receipt: string, attempt: number,
  transport: PushPost = post): Promise<Outcome> {
  const opened = openPush(config, target);
  if (!opened || (receipt !== "test" && !DELIVERY_ID.test(receipt))) return failure("configuration", attempt);
  if (opened.mode === "sandbox") return { status: "simulated" };
  let details: RequestDetails;
  try {
    // Encrypted, opaque lookup only. Even an in-flight message contains no URL or order information.
    details = generateRequestDetails(opened.sub, JSON.stringify({ device: target.id, receipt }), {
      TTL: receipt === "test" ? 60 : 3600, urgency: "normal", contentEncoding: "aes128gcm", vapidDetails: opened.vapid,
    });
  } catch {
    return failure("configuration", attempt);
  }
  try {
    const { status, retryAfter } = await transport(details);
    if (status === 201 || status === 202) return { status: "sent" };
    if (status === 404 || status === 410) return { status: "suppressed", code: "disconnected" };
    if (status === 429) return failure("rate_limited", attempt, retryAfter);
    if (status >= 300 && status < 500 && status !== 408) return failure("rejected", attempt);
    return { status: "dead", code: status >= 500 ? "provider_unavailable" : "invalid_response", uncertain: true };
  } catch (error) {
    const timeout = error instanceof Error && ["TimeoutError", "AbortError"].includes(error.name);
    return { status: "dead", code: timeout ? "timeout" : "network", uncertain: true };
  }
}
