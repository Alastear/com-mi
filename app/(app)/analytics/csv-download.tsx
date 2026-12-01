"use client";

import { useEffect, useRef, useState, type MouseEvent } from "react";
import { Download } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useDict } from "@/lib/i18n/client";

/** The link works natively too. Enhance it to keep range/permission errors beside the control. */
export function CsvDownload({ href, filename }: { href: string; filename: string }) {
  const t = useDict().analytics.csv;
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);

  async function download(event: MouseEvent<HTMLAnchorElement>) {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setPending(true);
    setError("");
    try {
      const res = await fetch(href, { cache: "no-store", signal: controller.signal });
      if (!res.ok || !res.headers.get("Content-Type")?.startsWith("text/csv")) {
        setError([400, 401, 403, 422].includes(res.status) && res.headers.get("Content-Type")?.startsWith("text/plain") ? await res.text() : t.failed);
        return;
      }
      const url = URL.createObjectURL(await res.blob());
      const link = document.createElement("a");
      link.href = url; link.download = filename;
      document.body.append(link); link.click(); link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1_000);
    } catch {
      if (!controller.signal.aborted) setError(t.failed);
    } finally {
      active.current = null;
      if (!controller.signal.aborted) setPending(false);
    }
  }
  return <div className="min-w-0 space-y-2">
    <Button asChild variant="outline"><a href={href} onClick={download} aria-busy={pending} aria-disabled={pending}>
      <Download aria-hidden />{pending ? t.preparing : t.download}
    </a></Button>
    {error && <p role="alert" className="max-w-sm text-sm text-destructive">{error}</p>}
  </div>;
}
