"use client";

import Link from "next/link";
import { useState, useTransition, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { ArrowUpRight, ImagePlus, Plus } from "lucide-react";
import { toast } from "sonner";
import { ArtImage } from "@/components/art-image";
import { MediaUploader } from "@/components/media-uploader";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { formatLimit } from "@/lib/billing/plans";
import { newId } from "@/lib/db/id";
import { formatMoney } from "@/lib/format";
import { useLocale } from "@/lib/i18n/client";
import { fill } from "@/lib/i18n/dictionaries";
import { manageListing } from "@/lib/listings/actions";
import { HOLD_HOURS } from "@/lib/listings/rules";
import type { StudioListing } from "@/lib/listings/sql";
import { listingHref } from "@/lib/routes";
import type { SellerRound } from "@/lib/auctions/read";
import { AuctionControls } from "./auction-controls";

type Props = { rows: StudioListing[]; currency: string; handle: string; limit: number; editable: boolean; visible: boolean;
  auctions: { enabled: boolean; rounds: SellerRound[] } };

export function Studio({ rows, handle, currency, limit, editable, visible, auctions }: Props) {
  const { t, locale } = useLocale();
  const s = t.sale;
  const router = useRouter();
  const [editing, setEditing] = useState<{ id: string; item?: StudioListing }>();
  const [confirmArchive, setConfirmArchive] = useState("");
  const [error, setError] = useState("");
  const [pending, start] = useTransition();
  const rounds = new Map(auctions.rounds.map(a => [a.listing, a]));
  const active = rows.filter(x => x.status === "published" || (x.status === "auction" && !x.sold)).length;
  const full = active >= limit;
  const change = (next?: typeof editing) => {
    setEditing(next);
    setConfirmArchive("");
    setError("");
    window.scrollTo(0, 0);
  };
  const save = (input: unknown) => start(async () => {
    setError("");
    try {
      const res = await manageListing(input);
      if (!res.ok) { setError(s.errors[res.error]); return; }
      change();
      toast.success(s.saved);
    } catch { setError(s.errors.failed); }
  });
  const feedback = error && <p role="alert" className="flex flex-wrap items-center gap-2 text-sm text-destructive">
    {error}<Button variant="outline" type="button" onClick={() => { change(); router.refresh(); }}>{s.refresh}</Button>
  </p>;
  return <div className="mx-auto w-full max-w-4xl space-y-5 px-4 py-6 lg:py-8">
    <header className="flex flex-wrap items-center justify-between gap-4">
      <div className="max-w-xl">
        <h1 className="text-xl font-semibold tracking-tight">{auctions.enabled || rounds.size ? t.auction.studio : s.heading}</h1>
        <p className="mt-1 text-sm text-muted-foreground">{s.intro}</p>
        {auctions.enabled && <p className="mt-1 text-sm">{t.auction.hint}</p>}
        <p className="mt-2 text-sm tabular-nums">{s.active} · {active} / {formatLimit(limit, t.compare.values.unlimited)}</p>
      </div>
      {editable && !editing && <Button disabled={pending} onClick={() => change({ id: newId("lst") })}>
        <Plus aria-hidden />{s.create}
      </Button>}
    </header>
    {!editable ? <p>{s.readOnly}</p> : !visible && <p className="rounded-xl border bg-muted/50 p-4 text-sm">
      {s.hidden} <Link className="underline" href="/shop">{t.nav.shop}</Link> · <Link className="underline" href="/settings?tab=payments">{t.nav.settings}</Link>
    </p>}
    {full && <p className="text-sm">{s.limit}</p>}
    {editing && editable ? <Editor key={editing.id} {...editing} currency={currency} full={full} pending={pending}
      save={save} cancel={() => change()} feedback={feedback} /> : <>
      {feedback}
      {!rows.length && <Card className="items-center gap-2 border-dashed p-8 text-center">
        <ImagePlus aria-hidden className="mb-1 size-7 text-muted-foreground" />
        <p className="font-medium">{s.empty}</p><p className="text-sm text-muted-foreground">{s.emptyHint}</p>
      </Card>}
      <ul className="space-y-4">
        {rows.map(x => <li key={x.id}>
          <Card className="gap-4 p-4">
            <div className="flex items-start gap-4">
              {x.url && <ArtImage src={x.url} alt="" className="size-20 shrink-0 sm:size-28" />}
              <div className="min-w-0 space-y-1.5 wrap-anywhere">
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <Badge variant={x.status === "published" ? "default" : "secondary"}>{s.status[x.status]}</Badge>
                  {s[x.kind]}
                </div>
                <h2 className="font-semibold">{x.title}</h2>
                {x.status !== "auction" && <>
                  <p className="text-sm tabular-nums">{formatMoney(x.price_cents, x.currency, locale)}</p>
                  <p className="text-sm text-muted-foreground">{fill(s.inventory, {
                    free: x.available, held: x.slots - x.available - x.sold, sold: x.sold,
                  })}</p>
                </>}
              </div>
            </div>
            {x.status === "published" && x.currency !== currency && <p className="text-sm">{s.mismatch}</p>}
            <details className="text-sm">
              <summary className="cursor-pointer text-muted-foreground">{s.description} · {s.rights}</summary>
              <div className="mt-2 space-y-2 wrap-anywhere whitespace-pre-wrap">
                <p>{x.description}</p><p>{x.rights}</p><p>{fill(s.timing, { n: x.delivery_days })}</p>
              </div>
            </details>
            {editable && x.status !== "archived" && x.status !== "auction" && <div className="flex flex-wrap items-center gap-2">
              {x.status === "published" && visible && x.currency === currency && <Button asChild variant="outline">
                <Link href={listingHref(handle, x.id)}>{s.view}<ArrowUpRight aria-hidden /></Link>
              </Button>}
              {x.status !== "sold" && <Button variant="outline" disabled={pending} onClick={() => change({ id: x.id, item: x })}>{t.common.edit}</Button>}
              {x.status === "published" && <Button variant="outline" disabled={pending}
                onClick={() => save({ id: x.id, revision: x.revision, status: "paused" })}>{s.pause}</Button>}
              {confirmArchive !== x.id ? <Button variant="ghost" disabled={pending} onClick={() => setConfirmArchive(x.id)}>{s.archive}</Button> :
                <div className="flex w-full flex-wrap items-center gap-2 border-t pt-3">
                  <p className="flex-1 basis-60 text-sm">{s.archiveHint}</p>
                  <Button variant="outline" disabled={pending} onClick={() => setConfirmArchive("")}>{t.common.cancel}</Button>
                  <Button disabled={pending} onClick={() => save({ id: x.id, revision: x.revision, status: "archived" })}>{t.common.confirm}</Button>
                </div>}
            </div>}
            {(x.status === "auction" || (x.status === "draft" && x.slots === 1)) &&
              <AuctionControls key={x.revision} item={x} handle={handle} round={rounds.get(x.id)}
                enabled={editable && visible && auctions.enabled && x.currency === currency} />}
          </Card>
        </li>)}
      </ul>
    </>}
  </div>;
}

function Editor({ id, item, currency, full, pending, save, cancel, feedback }: {
  id: string; item?: StudioListing; currency: string; full: boolean; pending: boolean;
  save: (input: unknown) => void; cancel: () => void; feedback: React.ReactNode;
}) {
  const { t } = useLocale();
  const s = t.sale;
  const [kind, setKind] = useState(item?.kind ?? "adopt");
  const [cover, setCover] = useState({ id: item?.cover_media_id, url: item?.url });
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const status = (e.nativeEvent as SubmitEvent).submitter?.getAttribute("value") ?? item?.status ?? "draft";
    save({ id, revision: item?.revision ?? 0, kind, status, currency, cover: cover.id, title: form.get("title"),
      description: form.get("description"), rights: form.get("rights"), days: Number(form.get("days")),
      price: Number(form.get("price")), slots: item?.slots ?? (kind === "adopt" ? 1 : Number(form.get("slots"))) });
  }
  const field = "grid min-w-0 gap-2 text-sm font-medium";
  return <Card className="gap-4 p-4 sm:p-6">
    <h2 className="text-lg font-semibold">{item ? s.edit : s.create}</h2>
    <form onSubmit={submit}>
      <fieldset disabled={pending} className="min-w-0 space-y-5">
        <fieldset disabled={!!item} className="grid min-w-0 gap-3 sm:grid-cols-2">
          <legend className="mb-2 text-sm font-medium">{s.type}</legend>
          {(["adopt", "ych"] as const).map(value => <label key={value}
            className="flex items-start gap-3 rounded-xl border p-4 has-checked:border-primary has-checked:bg-primary/5">
            <input name="kind" type="radio" className="mt-1 accent-primary" checked={kind === value} onChange={() => setKind(value)} />
            <span className="text-sm font-medium">{s[value]}<span className="mt-1 block font-normal text-muted-foreground">{value === "adopt" ? s.adoptHint : s.ychHint}</span></span>
          </label>)}
        </fieldset>
        {kind === "ych" && <label className={field}>{s.slots}
          <Input type="number" inputMode="numeric" required readOnly={!!item} name="slots" min={1} max={20} defaultValue={item?.slots ?? 2} />
        </label>}
        <p className="text-sm text-muted-foreground">{s.fixedStock}</p>
        <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_2fr]">
          <div className="min-w-0 space-y-2">
            {cover.url && <ArtImage src={cover.url} alt={s.cover} className="w-full [&>img]:object-contain" />}
            <MediaUploader kind="listing" label={s.cover} className="p-4 focus-within:ring-2 focus-within:ring-ring"
              onUploaded={(id, url) => setCover({ id, url })} />
            <p className="text-xs text-muted-foreground">{s.coverHint}</p>
          </div>
          <div className="min-w-0 space-y-4">
            <label className={field}>{s.title}<Input required name="title" defaultValue={item?.title} maxLength={100} /></label>
            <label className={field}>{s.description}
              <Textarea required rows={4} name="description" defaultValue={item?.description} maxLength={2000} />
            </label>
            <label className={field}>{s.rights}
              <Textarea required rows={3} name="rights" defaultValue={item?.rights} maxLength={1500} placeholder={s.rightsHint} />
            </label>
            <div className="grid gap-4 sm:grid-cols-2">
              <label className={field}>{fill(s.price, { currency })}
                <Input type="number" inputMode="numeric" required name="price" min={1} max={1000000} defaultValue={item && item.price_cents / 100} />
              </label>
              <label className={field}>{s.days}
                <Input type="number" inputMode="numeric" required name="days" min={1} max={365} defaultValue={item?.delivery_days ?? 7} />
              </label>
            </div>
          </div>
        </div>
        <p className="rounded-lg bg-muted/60 p-3 text-sm">{fill(s.policy, { n: HOLD_HOURS })} {item && s.noChange}</p>
        {feedback}
        <div className="flex flex-wrap justify-end gap-2">
          <Button type="button" variant="ghost" onClick={cancel}>{t.common.cancel}</Button>
          {item?.status !== "published" && <Button type="submit" value={item?.status ?? "draft"} variant="outline">
            {item?.status === "paused" ? t.common.save : s.saveDraft}
          </Button>}
          <Button type="submit" value="published" disabled={full && item?.status !== "published"}>
            {item?.status === "published" ? t.common.save : s.publish}
          </Button>
        </div>
      </fieldset>
    </form>
  </Card>;
}
