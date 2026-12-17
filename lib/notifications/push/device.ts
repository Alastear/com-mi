import { createHash } from "node:crypto";

// The cookie is a random capability to *revoke*, never a session or permission to read.
export const DEVICE_COOKIE = "com-mi-push";
export const DEVICE_ID = /^psh_[a-f0-9]{64}$/;
export const digest = (value: string) => createHash("sha256").update(value).digest("hex");
export const sessionTag = (session: string) => digest(`push-session:${session}`).slice(0, 24);

export function deviceId(token?: string | null) {
  return token && /^[a-f0-9]{64}$/.test(token) ? `psh_${digest(token)}` : null;
}
