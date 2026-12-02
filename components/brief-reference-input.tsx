"use client";

import { useRef, useState } from "react";
import { ImagePlus, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ReferenceList } from "@/components/reference-list";
import { fill } from "@/lib/i18n/dictionaries";
import { useDict } from "@/lib/i18n/client";
import { prepareImage } from "@/lib/media/prepare";
import { cancelReferenceAttempt, discardReference } from "@/lib/references/actions";
import { MAX_IMAGE_BYTES, MAX_REFERENCES, MAX_SOURCE_BYTES, SOURCE_TYPES, referenceName, type ReferenceError, type ReferenceFile } from "@/lib/references/rules";

type Item = { file: File; request: string; image?: Blob; unconfirmed?: boolean };
export function BriefReferenceInput({ serviceId, files, signedIn, signIn, onFile, onRemove, onBlockedChange }: {
  serviceId: string;
  files: ReferenceFile[];
  signedIn: boolean;
  signIn: () => void;
  onFile: (file: ReferenceFile) => void;
  onRemove: (id: string) => void;
  onBlockedChange: (value: boolean) => void;
}) {
  const t = useDict().references;
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [queue, setQueue] = useState<Item[]>([]);
  const [error, setError] = useState<ReferenceError | null>(null);

  async function upload(item: Item): Promise<ReferenceError | null> {
    const { file } = item;
    if (!SOURCE_TYPES.includes(file.type) || !file.size) return "invalidImage";
    if (file.size > MAX_SOURCE_BYTES) return "tooLarge";
    if (!item.image) {
      try {
        item.image = (await prepareImage(file)).blob;
      } catch { return "invalidImage"; }
    }
    if (item.image.size > MAX_IMAGE_BYTES) return "tooLarge";
    try {
      const r = await fetch("/api/brief-references", {
        method: "POST",
        headers: {
          "Content-Type": "image/webp",
          "X-Reference-Request": item.request,
          "X-Reference-Service": serviceId,
          "X-Reference-Name": encodeURIComponent(referenceName(file.name)),
        },
        body: item.image,
      });
      const result = await r.json();
      if (r.ok && result.file) {
        onFile(result.file);
        return null;
      }
      if (r.status >= 500 || result.error === "changed") item.unconfirmed = true;
      return Object.hasOwn(t.errors, result.error) ? result.error : "retry";
    } catch {
      // The server might have accepted these pixels even though the response was lost.
      item.unconfirmed = true;
      return "retry";
    }
  }

  async function run(items: Item[]) {
    setBusy(true);
    onBlockedChange(true);
    setQueue([]);
    setError(null);
    for (const [i, item] of items.entries()) {
      const failure = await upload(item);
      if (failure) {
        setQueue(items.slice(i));
        setError(failure);
        setBusy(false);
        return;
      }
    }
    setBusy(false);
    onBlockedChange(false);
  }
  async function skip() {
    const [item, ...rest] = queue;
    if (item.unconfirmed) {
      setBusy(true);
      try {
        const denied = await cancelReferenceAttempt(serviceId, item.request);
        if (denied) { setError(denied); setBusy(false); return; }
      } catch { setError("retry"); setBusy(false); return; }
    }
    await run(rest);
  }
  async function remove(id: string) {
    setBusy(true); onBlockedChange(true);
    try {
      if (await discardReference(id)) { onRemove(id); if (!queue.length) setError(null); }
      else { onRemove(id); setError("changed"); }
    } catch { setError("retry"); }
    setBusy(false); onBlockedChange(queue.length > 0);
  }
  return <section aria-label={t.title} className="min-w-0 space-y-2 rounded-lg border p-4">
    <h3 className="text-sm font-medium">{t.title} <span className="text-xs font-normal text-muted-foreground">· {t.optional}</span></h3>
    <p className="text-sm">{t.privacy}</p>
    <p className="text-xs text-muted-foreground">{t.limits} {t.retention}</p>
    <ReferenceList files={files} labels={t} onRemove={signedIn ? remove : undefined} disabled={busy} />
    {signedIn ? <>
      <input ref={input} type="file" hidden multiple accept={SOURCE_TYPES.join(",")} aria-label={t.choose} onChange={e => {
        const chosen = Array.from(e.target.files ?? []); e.target.value = "";
        if (chosen.length + files.length > MAX_REFERENCES) { setError("limit"); return; }
        if (chosen.length) void run(chosen.map(file => ({file,request:crypto.randomUUID()})));
      }} />
      <div className="flex flex-wrap items-center gap-2"><Button type="button" variant="outline" disabled={busy || !!queue.length || files.length >= MAX_REFERENCES}
        onClick={() => input.current?.click()}><ImagePlus />{t.choose}</Button>
        <span role="status" className="flex items-center gap-1 text-xs text-muted-foreground">{busy
          ? <><Loader2 className="size-3 animate-spin" />{t.busy}</> : fill(t.count,{n:files.length})}</span></div>
    </> : <Button type="button" variant="outline" onClick={signIn}>{t.signInToAttach}</Button>}
    {error && <p role="alert" className="text-sm text-destructive [overflow-wrap:anywhere]">{queue[0] && `${queue[0].file.name}: `}{t.errors[error]}</p>}
    {!!queue.length && !busy && <div className="flex flex-wrap gap-2">
      {error === "signIn" ? <Button type="button" onClick={signIn}>{t.signInToAttach}</Button> :
        (error === "retry" || error === "rate" || error === "limit") && <Button type="button" onClick={() => run(queue)}>{t.retryFile}</Button>}
      <Button type="button" variant="outline" onClick={skip}>{t.skipFile}</Button>
    </div>}
  </section>;
}
