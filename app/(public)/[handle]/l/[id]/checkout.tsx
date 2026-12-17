"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { useDict } from "@/lib/i18n/client";
import { purchaseListing } from "@/lib/listings/actions";
import type { Checkout as Selection } from "@/lib/listings/sql";
import { orderRequestHref } from "@/lib/routes";

export function Checkout({ ych, ...quote }: Selection & { ych: boolean }) {
  const t = useDict();
  const s = t.sale;
  const router = useRouter();
  const [pending, start] = useTransition();
  const [accepted, setAccepted] = useState(false);
  const [error, setError] = useState("");
  const [request] = useState(quote.request);
  return <form className="space-y-4" onSubmit={e => {
    e.preventDefault();
    if (!accepted || pending) return;
    const note = new FormData(e.currentTarget).get("note");
    setError("");
    start(async () => {
      try {
        const result = await purchaseListing({ ...quote, request, accepted, note });
        if (result.ok) router.push(orderRequestHref(result.code));
        else setError(s.errors[result.error]);
      } catch { setError(s.errors.failed); }
    });
  }}>
    <label className="grid gap-2">{s.note} · {ych ? t.common.required : t.common.optional}
      <Textarea name="note" rows={3} maxLength={2000} required={ych} disabled={pending} />
    </label>
    <label className="flex cursor-pointer items-start gap-3">
      <input type="checkbox" checked={accepted} onChange={e => setAccepted(e.target.checked)} disabled={pending}
        className="mt-0.5 size-4 shrink-0 accent-primary" required />
      {s.accept}
    </label>
    {error && <p role="alert" className="text-destructive">{error}{" "}
      <button type="button" className="underline" onClick={() => { setAccepted(false); router.refresh(); }}>{s.refresh}</button>
    </p>}
    <Button type="submit" disabled={pending || !accepted} className="h-auto min-h-11 w-full whitespace-normal">
      {pending ? t.common.loading : s.checkout}
    </Button>
  </form>;
}
