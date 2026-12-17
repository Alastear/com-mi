export type Environment = Readonly<Record<string, string | undefined>>;
export type ReadinessCheck = { check: string; passed: boolean };

const REQUIRED = [
  "DATABASE_URL", "BETTER_AUTH_SECRET", "BETTER_AUTH_URL", "NEXT_PUBLIC_APP_URL", "CRON_SECRET",
  "R2_ACCOUNT_ID", "R2_PUBLIC_BUCKET", "R2_PRIVATE_BUCKET", "R2_PUBLIC_BASE_URL",
  "R2_PUBLIC_ACCESS_KEY_ID", "R2_PUBLIC_SECRET_ACCESS_KEY", "R2_PRIVATE_ACCESS_KEY_ID", "R2_PRIVATE_SECRET_ACCESS_KEY",
] as const;

function url(value: string | undefined) {
  try { return value ? new URL(value) : null; } catch { return null; }
}

export function databaseHost(env: Environment) {
  const parsed = url(env.DATABASE_URL);
  if (!parsed || !["postgres:", "postgresql:"].includes(parsed.protocol) ||
      !parsed.username || !parsed.password || parsed.pathname.length < 2 || parsed.port === "0" || parsed.hash) return null;
  // Never let a client override the preflighted endpoint with a libpq option,
  // a second host or a Neon endpoint/project selection in the startup packet.
  if (!/^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.?$/i.test(parsed.hostname) ||
      [...parsed.searchParams.keys()].some(key => !["sslmode", "channel_binding"].includes(key))) return null;
  try {
    for (const part of [parsed.username, parsed.password, parsed.pathname.slice(1)]) {
      if (decodeURIComponent(part).includes("\0")) return null;
    }
  } catch { return null; }
  // Pooled and direct URLs can point to the same Neon branch. A trailing
  // DNS root dot and hostname case do not identify a different server.
  return parsed.hostname.toLowerCase().replace(/\.$/, "").replace(/-pooler(?=\.)/, "");
}

function origin(value: string | undefined) {
  const parsed = url(value);
  if (!parsed || !["https:", "http:"].includes(parsed.protocol) || parsed.username || parsed.password ||
      parsed.search || parsed.hash || parsed.pathname !== "/") return null;
  parsed.hostname = parsed.hostname.replace(/\.$/, "");
  return parsed.origin;
}

// A rotated read-write token can still point at the same legacy Blob store.
export function blobStore(token?: string) {
  return /^vercel_blob_rw_([a-z0-9]+)_.+$/i.exec(token?.trim() ?? "")?.[1].toLowerCase();
}

// The offline check and the SDK must agree on which physical buckets are in scope.
export function r2Location(env?: Environment) {
  const account = env?.R2_ACCOUNT_ID?.trim().toLowerCase() ?? "";
  const pub = env?.R2_PUBLIC_BUCKET?.trim() ?? "", priv = env?.R2_PRIVATE_BUCKET?.trim() ?? "";
  const bucket = /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/;
  if (!/^[a-f0-9]{32}$/.test(account) || !bucket.test(pub) || !bucket.test(priv) || pub === priv) return null;
  return { account, R2_PUBLIC_BUCKET: pub, R2_PRIVATE_BUCKET: priv };
}

/** Offline configuration checks only. No network, database writes or secret values in the result. */
export function checkBetaEnvironment(target: Environment, production?: Environment, baseline: "production" | "staging" = "production"): ReadinessCheck[] {
  const checks: ReadinessCheck[] = [];
  const add = (check: string, passed: boolean) => checks.push({ check, passed });
  for (const key of REQUIRED) add(`configured:${key}`, !!target[key]?.trim());
  add("target:explicit-non-production", ["development", "staging"].includes(target.APP_ENV ?? "") && target.VERCEL_ENV !== "production");
  add("target:noindex", target.SITE_NOINDEX === "1");
  const appUrl = url(target.NEXT_PUBLIC_APP_URL);
  const app = origin(target.NEXT_PUBLIC_APP_URL);
  const local = appUrl && ["localhost", "127.0.0.1", "[::1]"].includes(appUrl.hostname);
  add("target:app-and-auth-origin", !!appUrl && !!app && app === origin(target.BETTER_AUTH_URL) &&
    (appUrl.protocol === "https:" || (target.APP_ENV === "development" && !!local && appUrl.protocol === "http:")));
  const targetHost = databaseHost(target), productionHost = production && databaseHost(production);
  add("target:valid-database-url", !!targetHost);
  const storage = r2Location(target), otherStorage = r2Location(production);
  add("target:separate-public-private-buckets", !!storage);
  const credentials = ["BETTER_AUTH_SECRET", "CRON_SECRET", "R2_PUBLIC_ACCESS_KEY_ID", "R2_PRIVATE_ACCESS_KEY_ID",
    "R2_PUBLIC_SECRET_ACCESS_KEY", "R2_PRIVATE_SECRET_ACCESS_KEY"] as const;
  const optionalKeys = ["DISCORD_WEBHOOK_KEY_V1", "WEB_PUSH_KEY_V1", "GOOGLE_CLIENT_SECRET",
    "BLOB_READ_WRITE_TOKEN", "BLOB_PRIVATE_READ_WRITE_TOKEN"];
  const keys = [...credentials, ...optionalKeys, "DATABASE_URL"];
  const secrets = (env: Environment | undefined, validHost: string | null | undefined) =>
    Object.fromEntries(keys.map(key => [key, key === "DATABASE_URL"
      ? validHost && decodeURIComponent(new URL(env!.DATABASE_URL!).password).trim()
      : env?.[key]?.trim()]));
  const values = secrets(target, targetHost), previous = secrets(production, productionHost);
  const unique = (key: string) => keys.every(other => other === key || values[other] !== values[key]);
  add("target:separate-public-private-keys", credentials.every(key => !!target[key]?.trim() && unique(key)));
  // Legacy notify() can use Resend's default sender with just the API key.
  // Account emails and legacy sends are independent of the outbox sandbox.
  add("target:outbound-email-disabled", !target.EMAIL_FROM && !target.RESEND_API_KEY);
  add("target:outbox-sandbox-or-off", !target.NOTIFICATION_OUTBOX || target.NOTIFICATION_OUTBOX === "sandbox");
  add("target:discord-sandbox-or-off", !target.DISCORD_DELIVERY ||
    (target.DISCORD_DELIVERY === "sandbox" && target.NOTIFICATION_OUTBOX === "sandbox"));
  add("target:push-sandbox-or-off", !target.VAPID_PRIVATE_KEY && (!target.WEB_PUSH_DELIVERY ||
    (target.WEB_PUSH_DELIVERY === "sandbox" && target.NOTIFICATION_OUTBOX === "sandbox")));
  if (target.WEB_PUSH_DELIVERY || target.WEB_PUSH_KEY_V1) {
    const key = target.WEB_PUSH_KEY_V1?.trim() ?? "";
    const bytes = Buffer.from(key, "base64");
    add("configured:WEB_PUSH_KEY_V1", bytes.length === 32 && bytes.toString("base64") === key);
  }
  if (target.DISCORD_DELIVERY || target.DISCORD_WEBHOOK_KEY_V1) {
    const key = target.DISCORD_WEBHOOK_KEY_V1?.trim() ?? "";
    const bytes = Buffer.from(key, "base64");
    add("configured:DISCORD_WEBHOOK_KEY_V1", bytes.length === 32 && bytes.toString("base64") === key);
  }
  add(`baseline:explicit-${baseline}-file`, production?.APP_ENV === baseline);
  add("isolated:database-host", !!targetHost && !!productionHost && targetHost !== productionHost);
  const isolated = (key: string) => !!values[key] && keys.every(other => previous[other] !== values[key]);
  add("isolated:database-password", !!previous.DATABASE_URL && isolated("DATABASE_URL"));
  for (const key of credentials) {
    add(`isolated:${key}`, !!production?.[key]?.trim() && isolated(key));
  }
  for (const key of optionalKeys) {
    if (target[key]) add(`isolated:${key}`, unique(key) && isolated(key));
  }
  if (target.BLOB_READ_WRITE_TOKEN || target.BLOB_PRIVATE_READ_WRITE_TOKEN) {
    const stores = [target.BLOB_READ_WRITE_TOKEN, target.BLOB_PRIVATE_READ_WRITE_TOKEN].map(blobStore);
    const other = [production?.BLOB_READ_WRITE_TOKEN, production?.BLOB_PRIVATE_READ_WRITE_TOKEN].filter(Boolean);
    add("isolated:blob-stores", stores.every(Boolean) && stores[0] !== stores[1] &&
      other.every(token => !!blobStore(token) && !stores.includes(blobStore(token))));
  }
  if (target.GOOGLE_CLIENT_ID || target.GOOGLE_CLIENT_SECRET) {
    add("isolated:google-oauth", !!target.GOOGLE_CLIENT_ID?.trim() && !!target.GOOGLE_CLIENT_SECRET?.trim() &&
      !!production?.GOOGLE_CLIENT_ID?.trim() && !!production.GOOGLE_CLIENT_SECRET?.trim() &&
      target.GOOGLE_CLIENT_ID.trim() !== production.GOOGLE_CLIENT_ID.trim());
  }
  for (const key of ["R2_PUBLIC_BUCKET", "R2_PRIVATE_BUCKET"] as const) {
    add(`isolated:${key}`, !!storage && !!otherStorage && (storage.account !== otherStorage.account ||
      ![otherStorage.R2_PUBLIC_BUCKET, otherStorage.R2_PRIVATE_BUCKET].includes(storage[key])));
  }
  const origins = [production?.NEXT_PUBLIC_APP_URL, production?.BETTER_AUTH_URL, production?.R2_PUBLIC_BASE_URL].map(origin);
  const assets = origin(target.R2_PUBLIC_BASE_URL);
  add("isolated:app-origin", !!app && origins.every(o => !!o && app !== o));
  add("isolated:public-storage-origin", !!assets && assets.startsWith("https://") && assets !== app &&
    origins.every(o => !!o && assets !== o));
  return checks;
}
