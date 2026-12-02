import { z } from "zod";
import { clampFilename } from "@/lib/storage/keys";

const MiB = 1024 ** 2;
export const MAX_REFERENCES = 5;
export const MAX_SOURCE_BYTES = 10 * MiB;
export const REFERENCE_QUOTA = 100 * MiB;
// Only resized pixels cross the function boundary (below Vercel's 4.5 MB request/response limit).
export const MAX_IMAGE_BYTES = 3 * MiB;
export const MAX_EDGE = 1600;
export const SOURCE_TYPES = ["image/jpeg", "image/png", "image/webp"];
export const ReferenceId = z.string().regex(/^ref_[0-9A-HJKMNP-TV-Z]{22}$/);
export const ReferenceIds = z.array(ReferenceId).max(MAX_REFERENCES).refine(ids => new Set(ids).size === ids.length);
export type ReferenceFile = { id: string; filename: string; bytes: number };
export type ReferenceError = "unavailable" | "signIn" | "invalidImage" | "tooLarge" | "limit" | "quota" | "retry" | "rate" | "changed";

/** Use a basename only. The stored file is always a metadata-free, static WebP. */
export function referenceName(name: string): string {
  const stem = (name.split(/[/\\]/).pop() ?? "").replace(/\.[^.]+$/, "").normalize("NFC")
    .replace(/[\p{Cc}\p{Cf}"]/gu, "").trim().replace(/^\.+|\.+$/g, "");
  return clampFilename(`${stem || "reference"}.webp`, 120);
}
