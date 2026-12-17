"use client";

import { useEffect, useId, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { BellRing, MonitorSmartphone, Send } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { useDict } from "@/lib/i18n/client";
import { updatePush } from "@/lib/notifications/push/actions";
import { browserConnected, clearBrowserPush, subscribeBrowser, support } from "@/lib/notifications/push/browser";
import type { PushSettings } from "@/lib/notifications/push/server";

export function PushAlerts({ value }: { value: PushSettings }) {
  const { push: t, outbox } = useDict();
  const router = useRouter();
  const heading = useId();
  const [pending, start] = useTransition();
  const [testing, setTesting] = useState(false);
  const [message, setMessage] = useState("");
  const [browser, setBrowser] = useState<ReturnType<typeof support> | "expired" | "checking">("checking");
  const { publicKey, sandbox, editable, devices, binding } = value;
  const current = devices.find(device => device.current);
  const others = devices.filter(device => !device.current);

  useEffect(() => {
    if (!editable || sandbox || !publicKey) return;
    let generation = 0;
    async function check() {
      const latest = ++generation;
      const available = support();
      const missing = available === "supported" && current && !await browserConnected(publicKey!, current.id, binding).catch(() => false);
      if (latest === generation) setBrowser(missing ? "expired" : available);
    }
    void check();
    window.addEventListener("focus", check);
    document.addEventListener("visibilitychange", check);
    return () => {
      generation++;
      window.removeEventListener("focus", check);
      document.removeEventListener("visibilitychange", check);
    };
  }, [editable, sandbox, publicKey, current, binding]);

  const state = !editable ? "paused" : !sandbox && browser !== "supported" ? browser :
    value.expired ? "expired" : current ? "active" : "off";
  const full = !current && devices.length >= 5;
  const hint = state === "expired" ? current ? t.expired : t.status.expired :
    state === "unsupported" || state === "denied" || state === "install" || state === "paused" ? t[state] : null;

  function change(kind: "subscribe" | "test" | "remove", id?: string) {
    if (pending) return;
    setTesting(kind === "test");
    setMessage("");
    start(async () => {
      try {
        let subscription = null;
        if (kind === "subscribe" && publicKey) {
          subscription = await subscribeBrowser(publicKey, value.expired);
          setBrowser(support());
          if (!subscription) { setMessage(t.status.dismissed); return; }
        }
        const result = await updatePush(value.session, kind === "subscribe" ? { kind, shop: value.shop, subscription } : { kind, id });
        if ((result === "removed" || result === "expired") && id === current?.id && !sandbox) {
          await clearBrowserPush();
          setBrowser(support());
        }
        setMessage(result === "expired" ? "" : t.status[result]);
        if (result === "changed" || result === "failed") router.refresh();
      } catch {
        setBrowser(support());
        setMessage(t.status.failed);
        router.refresh();
      }
    });
  }

  return <Card className="min-w-0 gap-4 p-4 sm:p-5" aria-labelledby={heading}>
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 id={heading} className="flex items-center gap-2 font-semibold"><MonitorSmartphone className="size-5" />{t.title}</h2>
      <Badge variant={state === "active" ? "default" : "secondary"}>{t.state[state]}</Badge>
    </div>
    <div>
      <h3 className="text-sm font-medium">{t.here}</h3>
      <p className="mt-1 text-sm text-muted-foreground">{t.detail}</p>
    </div>
    <div className="glass-panel flex items-center gap-3 rounded-xl border px-3 py-3 text-sm">
      <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-primary/10 text-primary"><BellRing className="size-4" /></span>
      <div><p className="font-medium">com-mi</p><p className="text-muted-foreground">{t.body}</p></div>
    </div>
    {sandbox && <p className="rounded-md bg-muted p-3 text-sm">{t.sandbox}</p>}
    {hint && <p className="text-sm">{hint}</p>}
    {full && editable && <p className="text-sm">{t.full}</p>}
    {current?.error && state === "active" && <p className="text-sm">{t.error}</p>}
    {current?.lastSuccess && <p className="text-xs text-muted-foreground">{t.latest}: {current.lastSuccess}</p>}
    <div className="flex flex-col gap-2 empty:hidden sm:flex-row sm:flex-wrap">
      {!current && !full && (state === "off" || state === "expired") &&
        <Button disabled={pending} onClick={() => change("subscribe")}>{sandbox ? t.simulateOn : t.turnOn}</Button>}
      {current && state === "active" && <Button disabled={pending} onClick={() => change("test", current.id)}>
        <Send />{sandbox ? t.simulate : t.test}
      </Button>}
      {current && <Button variant="outline" disabled={pending} onClick={() => change("remove", current.id)}>{t.turnOff}</Button>}
    </div>
    {others.length > 0 && <div>
      <h3 className="text-sm font-medium">{t.others}</h3>
      <ul className="mt-2 divide-y border-y">
        {others.map(d => <li key={d.id} className="flex flex-wrap items-center justify-between gap-2 py-3">
          <div><p className="text-sm font-medium">{d.platform || t.device}</p>
            <p className="text-xs text-muted-foreground">{t.added}: {d.created}</p></div>
          <Button disabled={pending} variant="outline" aria-label={`${t.remove} · ${d.platform || t.device} · ${d.created}`}
            onClick={() => change("remove", d.id)}>{t.remove}</Button>
        </li>)}
      </ul>
    </div>}
    <p className="text-xs leading-relaxed text-muted-foreground">{t.privacy}</p>
    <p role="status" className="text-sm empty:hidden">{pending ? testing ? t.testing : outbox.saving : message}</p>
  </Card>;
}
