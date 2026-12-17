import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

/** Each channel supplies its own key and authenticated identity. Layout: 96-bit IV, ciphertext, tag. */
export function seal(key: Buffer, identity: Buffer, value: string) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv).setAAD(identity);
  return Buffer.concat([iv, cipher.update(value, "utf8"), cipher.final(), cipher.getAuthTag()]).toString("base64");
}

export function unseal(key: Buffer, identity: Buffer, encoded: string) {
  const data = Buffer.from(encoded, "base64");
  const decipher = createDecipheriv("aes-256-gcm", key, data.subarray(0, 12))
    .setAAD(identity).setAuthTag(data.subarray(-16));
  return Buffer.concat([decipher.update(data.subarray(12, -16)), decipher.final()]).toString("utf8");
}
