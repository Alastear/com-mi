"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { CalendarClock, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { useLocale } from "@/lib/i18n/client";
import { fill } from "@/lib/i18n/dictionaries";
import { changeOpening } from "@/lib/waitlist/actions";
import type { StudioRow } from "@/lib/waitlist/read";

export function WaitlistOpenings({ rows }: { rows: StudioRow[] }) {
  const { t: { waitlist: t } } = useLocale();
  const router = useRouter();
  const [refreshing, start] = useTransition();
  if (!rows.length) return null;
  const enabled = rows[0].enabled;
  return <Card className="mt-5 gap-3 p-4 text-sm sm:p-5">
    <div className="flex items-center gap-2">
      <CalendarClock className="size-5 shrink-0 text-primary" />
      <h2 className="text-base font-medium">{t.manage}</h2>
      <Button variant="ghost" size="icon-sm" className="ml-auto" aria-label={t.refresh}
        disabled={refreshing} onClick={() => start(() => router.refresh())}><RefreshCw /></Button>
    </div>
    <p className="leading-relaxed text-muted-foreground">{!enabled ? t.studioPaused :
      rows.some(r => r.accepting || r.opening) ? t.studioIntro : t.switchHint}</p>
    {rows.map(row => (row.accepting || row.opening) &&
      <ServiceRound key={`${row.service}:${row.opening ?? "new"}`} row={row} />)}
  </Card>;
}

function ServiceRound({ row }: { row: StudioRow }) {
  const { t: { waitlist: t } } = useLocale();
  const [pending, start] = useTransition();
  const [confirm, setConfirm] = useState(false);
  const [slots, setSlots] = useState("1");
  const [hours, setHours] = useState(24);
  const { shop, service, previous, opening, capacity, reserved, claimed, waiting, eligible } = row;
  const max = Math.min(waiting, row.available);
  const valid = Number.isInteger(+slots) && +slots >= 1 && +slots <= max;
  const used = reserved + claimed;
  function act(kind: "open" | "close" | "refill") {
    start(async () => {
      const input = kind === "open" ? { kind, shop, service, previous, capacity: +slots, hours } :
        { kind, shop, service, opening };
      const result = await changeOpening(input).catch(() => "failed" as const);
      if (["opened", "closed", "refilled"].includes(result)) toast.success(t.result[result]);
      else toast(t.result[result]);
    });
  }

  return <section className="min-w-0 space-y-3 border-t pt-4" aria-busy={pending}>
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="break-words font-semibold">{row.title}</h3>
      <p className="tabular rounded-md bg-muted/70 px-2 py-1">{fill(t.counts, { n: waiting })}</p>
    </div>
    {opening && capacity ? <>
      {row.accepting ? <>
        <div className="tabular flex flex-wrap gap-x-4 gap-y-1">
          <span className="font-medium">{fill(t.progress, { used, total: capacity })}</span>
          <span>{fill(t.reserved, { n: reserved })}</span>
          <span>{fill(t.claimed, { n: claimed })}</span>
          <span>{fill(t.eligible, { n: eligible })}</span>
        </div>
        <p className="tabular text-muted-foreground">
          {claimed === capacity ? t.finished : fill(t.ttl, { n: row.hours! })}
          {row.next && ` · ${fill(t.next, { time: row.next })}`}
        </p>
      </> : <p>{t.stale}</p>}
      {confirm && <p>{t.closeHint}</p>}
      <div className="flex flex-wrap gap-2">
        {confirm ? <>
          <Button variant="outline" disabled={pending} onClick={() => setConfirm(false)}>{t.cancel}</Button>
          <Button variant="destructive" disabled={pending} onClick={() => act("close")}>{t.confirmClose}</Button>
        </> : <>
          {row.accepting && eligible > 0 && used < capacity && <Button disabled={pending || !row.available}
            onClick={() => act("refill")}>{row.available ? t.refill : t.full}</Button>}
          <Button variant="outline" disabled={pending} onClick={() => setConfirm(true)}>{t.close}</Button>
        </>}
      </div>
    </> : max === 0 ? <p className="text-muted-foreground">{waiting ? t.full : t.noQueue}</p> :
      <form className="space-y-3" onSubmit={e => { e.preventDefault(); if (valid) act("open"); }}>
        <div className="flex flex-wrap items-end gap-3">
          <label className="flex flex-col gap-1">{t.openSlots}
            <Input type="number" inputMode="numeric" className="h-11 w-28" min={1} max={max}
              value={slots} disabled={pending} required onChange={e => setSlots(e.target.value)} />
          </label>
          <label className="flex flex-col gap-1">{t.hours}
            <select className="h-11 rounded-lg border border-input bg-card px-3 focus-visible:ring-2 focus-visible:ring-ring"
              value={hours} onChange={e => setHours(Number(e.target.value))} disabled={pending}>
              {[24, 48, 72].map(n => <option key={n} value={n}>{fill(t.ttl, { n })}</option>)}
            </select>
          </label>
        </div>
        <p className="text-muted-foreground">{fill(t.preview, { n: valid ? +slots : max, hours })}</p>
        <Button disabled={!valid || pending}>{pending ? t.busy : t.open}</Button>
      </form>}
  </section>;
}
