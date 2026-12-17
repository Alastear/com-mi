"use client";

import { useId, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { MessageSquare, Send } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useDict } from "@/lib/i18n/client";
import { updateDiscord } from "@/lib/notifications/discord/actions";
import type { DiscordView } from "@/lib/notifications/discord/sql";

export function DiscordAlerts({ owner, value }: { owner: string; value: DiscordView & { sandbox: boolean } }) {
  const { discord: t, outbox } = useDict();
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const router = useRouter();
  const [pending, start] = useTransition();
  const [testing, setTesting] = useState(false);
  const [message, setMessage] = useState("");
  const state = !value.id ? t.offline : !value.editable ? t.inactive :
    value.enabled ? t.active : value.tested ? t.ready : t.pending;

  function change(kind: "connect" | "test" | "enable" | "disable" | "disconnect") {
    if (pending) return;
    const payload = kind === "connect" ? { kind, url: input.current?.value, shop: value.shop }
      : { kind, id: value.id, version: value.version };
    if (input.current) input.current.value = "";
    setTesting(kind === "test");
    setMessage("");
    start(async () => {
      try {
        const result = await updateDiscord(owner, payload);
        setMessage(t.status[result]);
        if (result === "changed" || result === "failed") router.refresh();
      } catch {
        setMessage(t.status.failed);
        router.refresh();
      }
    });
  }

  return <Card className="min-w-0 gap-4 p-4 sm:p-5" aria-labelledby={id}>
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 id={id} className="flex items-center gap-2 font-semibold"><MessageSquare className="size-5" />{t.title}</h2>
      <Badge variant={value.enabled && value.editable ? "default" : "secondary"}>{state}</Badge>
    </div>
    <div>
      <h3 className="text-sm font-medium">{t.event}</h3>
      <p className="mt-1 text-sm text-muted-foreground">{t.detail}</p>
    </div>
    {!value.editable ? <p className="rounded-md bg-muted p-3 text-sm">{t.paused}</p> :
      value.sandbox && <p className="rounded-md bg-muted p-3 text-sm">{t.sandbox}</p>}
    {!value.id ? <form className="space-y-2" onSubmit={e => { e.preventDefault(); change("connect"); }}>
      <Label htmlFor={`${id}-url`}>{t.url}</Label>
      <p className="text-sm text-muted-foreground" id={`${id}-guide`}>{t.guide}</p>
      <div className="flex flex-col gap-2 sm:flex-row">
        <Input id={`${id}-url`} ref={input} required disabled={pending} type="password" autoComplete="off"
          maxLength={256} spellCheck={false} aria-describedby={`${id}-guide`} placeholder="https://discord.com/api/webhooks/…" />
        <Button type="submit" disabled={pending}>{t.connect}</Button>
      </div>
    </form> : <>
      <div className="space-y-2 rounded-lg border p-3 text-sm [overflow-wrap:anywhere]">
        <p className="flex flex-wrap items-center justify-between gap-x-2">
          <span className="text-muted-foreground">{t.destination}</span>
          <code className="text-xs">discord.com/…/••••{value.suffix}/••••</code>
        </p>
        {value.last_success && <p className="flex flex-wrap justify-between gap-x-2">
          <span className="text-muted-foreground">{t.latest}</span>{value.last_success}
        </p>}
        {!value.enabled && value.editable && <div className="space-y-1 border-t pt-3">
          <p className="text-xs text-muted-foreground">{t.preview}</p>
          <p>{t.testMessage}</p>
        </div>}
      </div>
      {value.error && <p className="text-sm">{value.error === "rate_limited"
        ? value.enabled ? t.retryHint : t.status.limited : t.errorHint}</p>}
      <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
        {value.enabled ? <Button disabled={pending} variant="outline" onClick={() => change("disable")}>{t.turnOff}</Button>
          : value.editable && <>
            {value.tested && <Button disabled={pending} onClick={() => change("enable")}>{t.turnOn}</Button>}
            <Button disabled={pending} variant={value.tested ? "outline" : "default"} onClick={() => change("test")}>
              <Send />{value.sandbox ? t.simulate : t.test}
            </Button>
          </>}
        <Button disabled={pending} variant="ghost" className="sm:ml-auto" onClick={() => change("disconnect")}>{t.remove}</Button>
      </div>
      <p className="text-xs text-muted-foreground">{t.stopHint}</p>
    </>}
    <p role="status" className="text-sm empty:hidden [overflow-wrap:anywhere]">
      {pending ? testing ? t.testing : outbox.saving : message}
    </p>
  </Card>;
}
