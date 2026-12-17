import { EXTEND_MINUTES, MAX_EXTENSION } from "@/lib/auctions/rules";
import { fill, type Dictionary } from "@/lib/i18n/dictionaries";
import { HOLD_HOURS } from "@/lib/listings/rules";

export function AuctionRules({ t }: { t: Dictionary }) {
  return <div className="space-y-2 rounded-lg bg-muted/60 p-3 text-sm">
    <p>{fill(t.auction.policy, { minutes: EXTEND_MINUTES, max: MAX_EXTENSION })}</p>
    <p>{fill(t.auction.rules, { hours: HOLD_HOURS })}</p>
  </div>;
}
