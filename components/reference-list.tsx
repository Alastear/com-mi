import { Download, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { formatBytes } from "@/lib/format";
import type { Dictionary } from "@/lib/i18n/dictionaries";
import type { ReferenceFile } from "@/lib/references/rules";

export function ReferenceList({ files, labels, onRemove, disabled }: {
  files: ReferenceFile[]; labels: Dictionary["references"]; onRemove?: (id: string) => void; disabled?: boolean;
}) {
  if (!files.length) return null;
  return <ul className="divide-y rounded-lg border px-3">
    {files.map(f => <li key={f.id} className="flex min-w-0 items-center gap-2 py-1 text-sm">
      <a href={`/api/brief-references/${f.id}`} download rel="noreferrer" aria-label={`${labels.download}: ${f.filename}`}
        className="flex min-h-11 min-w-0 flex-1 items-center gap-2 underline decoration-muted-foreground/50 underline-offset-2">
        <Download aria-hidden className="size-4 shrink-0" /><span className="[overflow-wrap:anywhere]">{f.filename}</span>
      </a>
      <span className="shrink-0 text-xs text-muted-foreground">{formatBytes(f.bytes)}</span>
      {onRemove && <Button type="button" variant="ghost" size="icon" className="size-11" disabled={disabled} onClick={() => onRemove(f.id)}
        aria-label={`${labels.remove}: ${f.filename}`}><X /></Button>}
    </li>)}
  </ul>;
}
