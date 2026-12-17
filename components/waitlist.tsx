"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { ArrowRight, Bell, Clock3, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { useLocale } from "@/lib/i18n/client";
import { fill } from "@/lib/i18n/dictionaries";
import { dynamicHref, serviceHref } from "@/lib/routes";
import { changeWaitlist } from "@/lib/waitlist/actions";
import type { ClientRow } from "@/lib/waitlist/read";

type Props = { userId?: string; row: ClientRow; sandbox: boolean; inList?: boolean };

export function WaitlistCard({ userId, row, sandbox, inList }: Props) {
  const { t: { waitlist: t } } = useLocale();
  const router = useRouter();
  const pathname = usePathname();
  const [busy, start] = useTransition();
  const [consent, setConsent] = useState(false);
  const [email, setEmail] = useState(false);
  const [code, setCode] = useState("");
  const [releasing, setReleasing] = useState(false);
  const { state, entry, shop, service, expires } = row;
  const invited = state === "invited";
  const showEmail = state === "waiting" || invited;
  const href = row.handle && row.slug && serviceHref(row.handle, encodeURIComponent(row.slug));

  function act(kind: "join" | "leave" | "mute" | "confirm") {
    if (!userId || (kind === "join" && !consent)) return;
    start(async () => {
      const action = kind === "join" ? { kind, shop, service, consent: 1, email } :
        { kind, shop, entry, ...(kind === "confirm" && { code }) };
      const result = await changeWaitlist(userId, action).catch(() => "failed" as const);
      if (["joined", "left", "confirmed", "muted"].includes(result)) toast.success(t.result[result]);
      else toast.error(t.result[result]);
    });
  }

  return <Card className="mb-5 gap-3 p-4 text-sm sm:p-5" aria-busy={busy}>
    {inList && <div className="min-w-0">
      <h3 className="break-words text-base font-semibold">{row.title ?? t.hidden}</h3>
      {row.name && <p className="break-words text-muted-foreground">{row.name}</p>}
    </div>}
    <div className="flex items-center gap-2 font-medium">
      <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-primary/10 text-primary">
        {invited ? <Bell className="size-4" /> : <Clock3 className="size-4" />}
      </span>
      <p role="status">{state === "join" ? t.title : t[state]}</p>
      {entry && <Button size="icon-sm" variant="ghost" className="ml-auto" disabled={busy}
        aria-label={t.refresh} onClick={() => start(() => router.refresh())}><RefreshCw /></Button>}
    </div>
    {state === "join" && <>
      <p className="max-w-prose leading-relaxed">{t.intro}</p>
      <p className="text-muted-foreground">{t.noCharge}</p>
      {userId ? <>
        <label className="flex cursor-pointer items-start gap-3 py-1">
          <Checkbox className="mt-0.5" disabled={busy} checked={consent} onCheckedChange={v => setConsent(v === true)} />
          {t.consent}
        </label>
        {row.email === "available" && <label className="flex cursor-pointer items-start gap-3 py-1">
          <Checkbox className="mt-0.5" disabled={busy} checked={email} onCheckedChange={v => setEmail(v === true)} />
          {t.email}
        </label>}
        {sandbox && email && <p className="text-muted-foreground">{t.sandbox}</p>}
        <Button className="self-start" disabled={busy || !consent} onClick={() => act("join")}>
          <Bell />{busy ? t.busy : t.join}
        </Button>
      </> : <Button asChild className="self-start">
        <Link href={dynamicHref(`/sign-in?next=${encodeURIComponent(pathname)}`)}>{t.signIn}<ArrowRight /></Link>
      </Button>}
    </>}
    {state === "expired" && <p>{t.expireBody}</p>}
    {state === "paused" && <p>{t.pausedBody}</p>}
    {invited && expires && <p className="tabular font-medium">{fill(t.until, { time: expires })}</p>}
    {state === "waiting" && <p className="max-w-prose text-muted-foreground">{t.intro}</p>}
    {showEmail && row.email === "pending" && <form className="space-y-3 rounded-lg border bg-muted/30 p-3"
      onSubmit={e => { e.preventDefault(); act("confirm"); }}>
      <p>{t.verify}</p>
      {sandbox && <p className="font-medium">{t.sandbox}</p>}
      <div className="flex flex-wrap items-end gap-2">
        <label className="flex min-w-0 flex-col gap-1">{t.code}
          <Input className="tabular max-w-44 tracking-widest" autoComplete="one-time-code" inputMode="numeric"
            required pattern="[0-9]{8}" maxLength={8} value={code} disabled={busy}
            onChange={e => setCode(e.target.value.replace(/[^0-9]/g, ""))} />
        </label>
        <Button disabled={busy || code.length !== 8}>{t.confirm}</Button>
      </div>
    </form>}
    {showEmail && row.email !== "pending" && <p className="text-muted-foreground">
      {row.email === "confirmed" ? t.emailOn : row.email === "expired" ? t.emailExpired : t.emailOff}
    </p>}
    {entry && (releasing && invited ? <>
      <p>{t.releaseHint}</p>
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" disabled={busy} onClick={() => setReleasing(false)}>{t.cancel}</Button>
        <Button variant="destructive" disabled={busy} onClick={() => act("leave")}>{t.release}</Button>
      </div>
    </> : <div className="flex flex-wrap items-center gap-2">
      {inList && href && showEmail && <Button asChild variant={invited ? "default" : "outline"}>
        <Link href={href} className="max-w-full whitespace-normal">{invited ? t.review : t.view}<ArrowRight /></Link>
      </Button>}
      {!inList && <Button asChild variant="outline"><Link href="/my/requests#waitlist">{t.myList}</Link></Button>}
      {row.email !== "off" && state !== "expired" &&
        <Button variant="ghost" disabled={busy} onClick={() => act("mute")}>{t.mute}</Button>}
      <Button variant="ghost" disabled={busy} onClick={() => invited ? setReleasing(true) : act("leave")}>
        {invited ? t.release : state === "expired" ? t.dismiss : t.leave}
      </Button>
    </div>)}
  </Card>;
}
