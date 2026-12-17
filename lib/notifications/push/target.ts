import { createECDH, ECDH } from "node:crypto";
import { z } from "zod";
import type { Viewer } from "../outbox/access";
import { outboxMode } from "../outbox/policy";
import { seal, unseal } from "../secret";
import { DEVICE_ID, digest } from "./device";

export type PushConfig =
  | { mode: "sandbox"; key: Buffer }
  | { mode: "web_push"; key: Buffer; vapid: { publicKey: string; privateKey: string; subject: string } };

export function pushConfig(env = process.env): PushConfig | null {
  const rel = outboxMode(env);
  const encoded = env.WEB_PUSH_KEY_V1?.trim() ?? "";
  const key = Buffer.from(encoded, "base64");
  if (key.length !== 32 || key.toString("base64") !== encoded ||
      [env.DISCORD_WEBHOOK_KEY_V1, env.BETTER_AUTH_SECRET, env.CRON_SECRET].some(secret => secret?.trim() === encoded)) return null;
  if (rel === "sandbox" && env.WEB_PUSH_DELIVERY === "sandbox") return { key, mode: "sandbox" };
  if (rel !== "resend" || env.WEB_PUSH_DELIVERY !== "vapid") return null;
  const origin = URL.parse(env.NEXT_PUBLIC_APP_URL ?? "");
  const publicKey = env.VAPID_PUBLIC_KEY?.trim() ?? "", privateKey = env.VAPID_PRIVATE_KEY?.trim() ?? "";
  const subject = env.VAPID_SUBJECT?.trim() ?? "";
  if (!origin || origin.protocol !== "https:" || origin.href !== origin.origin + "/" ||
      !subject.startsWith("mailto:") || !z.email().safeParse(subject.slice(7)).success) return null;
  try {
    const bytes = Buffer.from(privateKey, "base64url");
    if (bytes.length !== 32 || bytes.toString("base64url") !== privateKey || bytes.equals(key)) return null;
    const pair = createECDH("prime256v1");
    pair.setPrivateKey(bytes);
    if (pair.getPublicKey().toString("base64url") !== publicKey) return null;
    return { mode: "web_push", key, vapid: { publicKey, privateKey, subject } };
  } catch {
    return null;
  }
}

// Match the original string. Reject credentials, ports, query/fragment, parser
// normalization, escaped separators and unreviewed providers before storing OR sending.
const endpoint = /^https:\/\/(?:fcm\.googleapis\.com\/(?:fcm\/send|wp)\/|updates\.push\.services\.mozilla\.com\/wpush\/v[12]\/|web\.push\.apple\.com\/)[A-Za-z0-9_:-]{16,1900}$/;
export const subscription = z.strictObject({
  endpoint: z.string().regex(endpoint),
  keys: z.strictObject({ p256dh: z.string().length(87), auth: z.string().length(22) }),
}).refine(({ keys }) => {
  try {
    const point = Buffer.from(keys.p256dh, "base64url"), auth = Buffer.from(keys.auth, "base64url");
    return auth.length === 16 && auth.toString("base64url") === keys.auth && point.length === 65 &&
      ECDH.convertKey(point, "prime256v1").toString("base64url") === keys.p256dh;
  } catch {
    return false;
  }
});

type Identity = {
  id: string; owner_user_id: string; session_id: string; creator_page_id: string;
  key_version: number; mode: string; endpoint_hash: string;
};
export type Target = Identity & { encrypted_target: string };

function aad(config: PushConfig, c: Identity) {
  return Buffer.from(JSON.stringify(["web_push", c.key_version, c.mode, c.owner_user_id, c.creator_page_id,
    c.session_id, c.id, c.endpoint_hash, config.mode === "web_push" ? config.vapid.publicKey : null]));
}

export function sealPush(config: PushConfig, v: Viewer, shop: string, id: string, input: unknown): Target | null {
  if (!DEVICE_ID.test(id)) return null;
  const sub = config.mode === "web_push" ? subscription.safeParse(input).data : null;
  if (config.mode === "web_push" ? !sub : input !== null) return null;
  const identity = {
    id, owner_user_id: v.userId, session_id: v.sessionId, creator_page_id: shop, key_version: 1,
    mode: config.mode, endpoint_hash: digest(sub?.endpoint ?? `sandbox:${id}`),
  };
  return { ...identity, encrypted_target: seal(config.key, aad(config, identity), JSON.stringify(sub)) };
}

export function openPush(config: PushConfig, target: Target) {
  if (target.key_version !== 1 || target.mode !== config.mode || !DEVICE_ID.test(target.id)) return null;
  try {
    const input = JSON.parse(unseal(config.key, aad(config, target), target.encrypted_target));
    if (config.mode === "sandbox") return input === null ? { mode: config.mode } : null;
    const sub = subscription.parse(input);
    return digest(sub.endpoint) === target.endpoint_hash ? { mode: config.mode, sub, vapid: config.vapid } : null;
  } catch {
    return null;
  }
}
