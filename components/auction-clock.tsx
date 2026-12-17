"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { finishAuction } from "@/lib/auctions/actions";
import { useDict } from "@/lib/i18n/client";

// Only display the difference supplied by PostgreSQL. Recheck after waking,
// and on the detail page refresh bids while visible. The browser never closes
// a round itself or advances the stored deadline.
export function AuctionClock({ id, remaining, watch = false }: { id: string; remaining: number; watch?: boolean }) {
  const router = useRouter();
  const t = useDict();
  const [seconds, setSeconds] = useState(Math.max(0, Math.ceil(remaining / 1000)));
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const start = Date.now();
    let next = start + 15000, disposed = false, closing = false;
    function tick() {
      if (document.hidden || closing) return;
      const now = Date.now(), left = Math.max(0, Math.ceil((remaining - (now - start)) / 1000));
      setSeconds(left);
      if (!left) {
        closing = true;
        finishAuction(id).then(() => { if (!disposed) router.refresh(); })
          .catch(() => { if (!disposed) setFailed(true); });
      } else if (watch && now >= next) {
        next = now + 15000;
        router.refresh();
      }
    }
    const timer = window.setInterval(tick, 1000);
    document.addEventListener("visibilitychange", tick);
    if (remaining <= 0) queueMicrotask(() => { if (!disposed) tick(); });
    return () => { disposed = true; clearInterval(timer); document.removeEventListener("visibilitychange", tick); };
  }, [id, remaining, router, watch]);
  if (failed) return <button type="button" className="underline" onClick={() => router.refresh()}>{t.sale.refresh}</button>;
  if (!seconds) return <span role="status">{t.auction.finalizing}</span>;
  const hhmmss = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
    .map(value => String(value).padStart(2, "0")).join(":");
  return <span className="tabular-nums">{t.auction.remaining} <strong>{hhmmss}</strong></span>;
}
