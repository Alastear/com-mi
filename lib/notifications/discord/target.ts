import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { newId } from "@/lib/db/id";
import { outboxMode } from "../outbox/policy";

export type DiscordConfig = { mode: "discord" | "sandbox"; key: Buffer; origin: string };
export function discordConfig(env = process.env): DiscordConfig | null {
  const rel = outboxMode(env);
  const sandbox = rel === "sandbox" && env.DISCORD_DELIVERY === "sandbox";
  if (!sandbox && !(rel === "resend" && env.DISCORD_DELIVERY === "webhook")) return null;
  const encoded = env.DISCORD_WEBHOOK_KEY_V1?.trim() ?? "";
  const key = Buffer.from(encoded, "base64");
  if (key.length !== 32 || key.toString("base64") !== encoded) return null;
  if (sandbox) return { mode: "sandbox", key, origin: "https://example.invalid" };
  const url = URL.parse(env.NEXT_PUBLIC_APP_URL ?? "");
  if (!url || url.protocol !== "https:" || url.username || url.password || url.href !== url.origin + "/") return null;
  return { mode: "discord", key, origin: url.origin };
}

// Match the original string, before URL parser normalization. Never accept arbitrary hosts, ports,
// encodings, userinfo, redirects, tokens in query strings, threads or other Discord API methods.
const webhook = /^https:\/\/discord\.com\/api\/(?:v10\/)?webhooks\/([1-9]\d{16,19})\/([A-Za-z0-9_-]{50,128})$/;
type Identity = { id: string; owner_user_id: string; creator_page_id: string; mode: string; key_version: number };
export type Target = Identity & { encrypted_target: string; suffix: string; bucket: string };

function aad(c: Identity) {
  return Buffer.from(JSON.stringify(["discord", c.key_version, c.mode, c.owner_user_id, c.creator_page_id, c.id]));
}

function fingerprint(mode: string, id: string) {
  return createHash("sha256").update(`${mode}:${id}`).digest("hex");
}

export function sealWebhook(config: DiscordConfig, owner: string, shop: string, url: string): Target | null {
  const match = webhook.exec(url);
  if (!match) return null;
  const identity = { id: newId("dsc"), owner_user_id: owner, creator_page_id: shop, mode: config.mode, key_version: 1 };
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", config.key, iv).setAAD(aad(identity));
  const data = Buffer.concat([iv, cipher.update(url, "utf8"), cipher.final(), cipher.getAuthTag()]);
  return { ...identity, encrypted_target: data.toString("base64"), suffix: match[1].slice(-4), bucket: fingerprint(config.mode, match[1]) };
}

export function webhookPath(config: DiscordConfig, c: Target): string | null {
  if (config.mode !== c.mode || c.key_version !== 1) return null;
  try {
    const data = Buffer.from(c.encrypted_target, "base64");
    const decipher = createDecipheriv("aes-256-gcm", config.key, data.subarray(0, 12))
      .setAAD(aad(c)).setAuthTag(data.subarray(-16));
    const url = Buffer.concat([decipher.update(data.subarray(12, -16)), decipher.final()]).toString("utf8");
    const parts = webhook.exec(url);
    if (!parts || parts[1].slice(-4) !== c.suffix || fingerprint(config.mode, parts[1]) !== c.bucket) return null;
    return `/api/v10/webhooks/${parts[1]}/${parts[2]}?wait=true`;
  } catch {
    return null;
  }
}
