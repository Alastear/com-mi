"use client";

import { useId, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Bell, Mail } from "lucide-react";
import { Card } from "@/components/ui/card";
import { useDict } from "@/lib/i18n/client";
import { saveRequestAlerts } from "@/lib/notifications/outbox/actions";
import type { Preferences } from "@/lib/notifications/outbox/sql";

export function RequestAlerts({ owner, value, sandbox }: { owner: string; value: Preferences; sandbox: boolean }) {
  const t = useDict();
  const labels = t.outbox;
  const router = useRouter();
  const id = useId();
  const [pending, start] = useTransition();
  const [message, setMessage] = useState("");
  const channels = [
    { key: "in_app", title: t.settings.notifyInApp, hint: labels.bellHint, icon: Bell },
    { key: "email", title: t.settings.notifyEmail, hint: labels.emailHint, icon: Mail },
  ] as const;

  function toggle(key: "email" | "in_app") {
    if (pending) return;
    setMessage("");
    start(async () => {
      try {
        const saved = await saveRequestAlerts(owner, { ...value, [key]: !value[key] });
        setMessage(saved ? labels.saved : labels.changed);
        if (!saved) router.refresh();
      } catch {
        setMessage(labels.failed);
        router.refresh();
      }
    });
  }

  return <Card className="gap-3 p-4 sm:p-5" aria-labelledby={id}>
    <div>
      <h2 id={id} className="font-semibold">{labels.title}</h2>
      <p className="mt-1 text-sm text-muted-foreground">{labels.description}</p>
    </div>
    {sandbox && <p className="rounded-md bg-muted px-3 py-2 text-sm">{labels.sandbox}</p>}
    <div className="divide-y border-y">
      {channels.map(({ key, title, hint, icon: Icon }) =>
        <button key={key} type="button" role="switch" aria-checked={value[key]} aria-disabled={pending} aria-busy={pending}
          aria-labelledby={`${id}-${key}`} aria-describedby={`${id}-${key}-hint`} onClick={() => toggle(key)}
          className="group flex w-full cursor-pointer items-center gap-3 py-4 text-start focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ring aria-disabled:cursor-wait">
          <Icon aria-hidden className="size-5 shrink-0 text-muted-foreground" />
          <span className="min-w-0 flex-1">
            <span id={`${id}-${key}`} className="block font-medium">{title}</span>
            <span id={`${id}-${key}-hint`} className="mt-0.5 block text-sm text-muted-foreground">{hint}</span>
          </span>
          <span aria-hidden className="flex h-6 w-11 shrink-0 items-center rounded-full border border-muted-foreground bg-muted p-0.5 group-aria-checked:border-primary group-aria-checked:bg-primary">
            <span className="size-4 rounded-full bg-muted-foreground transition-transform motion-reduce:transition-none group-aria-checked:translate-x-5 group-aria-checked:bg-primary-foreground" />
          </span>
        </button>)}
    </div>
    <p className="text-xs leading-relaxed text-muted-foreground">{labels.note}</p>
    <p role="status" className="text-sm empty:hidden">{pending ? labels.saving : message}</p>
  </Card>;
}
