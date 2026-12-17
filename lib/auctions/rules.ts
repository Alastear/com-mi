import { z } from "zod";

// Policy 1 is part of the contract. New rules require a new policy, not
// different calculations for rounds already in progress.
export const EXTEND_MINUTES = 2;
export const MAX_EXTENSION = 30;
export const MAX_BID = 1_000_000;
export const ENDING_MINUTES = 10;
export const AuctionId = z.string().regex(/^auc_[0-9A-HJKMNP-TV-Z]{22}$/);
const amount = z.number().int().min(1).max(MAX_BID);
const item = { listing: z.string().regex(/^lst_[0-9A-HJKMNP-TV-Z]{22}$/), revision: z.number().int().min(1).max(2147483646) };
export const Manage = z.discriminatedUnion("action", [
  z.object({ ...item, action: z.literal("open"), start: amount, step: amount, hours: z.number().int().min(1).max(168) }).strict(),
  z.object({ ...item, action: z.literal("offer"), previous: AuctionId }).strict(),
  z.object({ ...item, action: z.literal("archive"), previous: AuctionId }).strict(),
  z.object({ ...item, action: z.literal("cancel"), previous: AuctionId }).strict(),
]);
export type Manage = z.infer<typeof Manage>;
export const BidInput = z.object({
  id: AuctionId, version: z.number().int().min(0).max(MAX_BID), request: z.uuid(), amount, agreed: z.literal(true),
}).strict();
export type BidInput = z.infer<typeof BidInput>;
export const Report = z.object({ id: AuctionId, reason: z.string().trim().min(5).max(500).refine(v => !v.includes("\0")) }).strict();
export type BidResult = "accepted" | "closed" | "low" | "changed" | "leading" | "unavailable" | "rate";
