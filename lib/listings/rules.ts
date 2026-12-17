import { z } from "zod";

const listingId = z.string().regex(/^lst_[0-9A-HJKMNP-TV-Z]{22}$/);
const revision = z.number().int().positive().max(2147483646);
const text = (max: number) => z.string().trim().min(1).max(max).refine(s => !s.includes("\0"));

export const Offer = z.object({
  id: listingId,
  revision: revision.or(z.literal(0)),
  status: z.enum(["draft", "published", "paused"]),
  kind: z.enum(["adopt", "ych"]),
  slots: z.number().int().min(1).max(20),
  title: text(100),
  description: text(2000),
  rights: text(1500),
  cover: z.string().regex(/^med_[0-9A-HJKMNP-TV-Z]{22}$/),
  currency: z.string().regex(/^[A-Z]{3}$/),
  price: z.number().int().min(1).max(1_000_000),
  days: z.number().int().min(1).max(365),
}).strict().refine(v => (v.kind === "ych" || v.slots === 1) && (v.revision > 0 || v.status !== "paused"));
export type Offer = z.infer<typeof Offer>;
export const ChangeStatus = z.object({
  id: listingId, revision, status: z.enum(["paused", "archived"]),
}).strict();
export type ChangeStatus = z.infer<typeof ChangeStatus>;

export const Purchase = z.object({
  id: listingId, revision, request: z.uuid(), terms: z.string().regex(/^[0-9a-f]{64}$/),
  accepted: z.literal(true), note: z.string().trim().max(2000).refine(s => !s.includes("\0")),
}).strict();
export type Purchase = z.infer<typeof Purchase>;
export const HOLD_HOURS = 24;
