import { timingSafeEqual } from "node:crypto";

export function authorizedCron(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret?.trim()) return false;
  const provided = Buffer.from(request.headers.get("authorization") ?? "");
  const expected = Buffer.from(`Bearer ${secret}`);
  return provided.length === expected.length && timingSafeEqual(provided, expected);
}
