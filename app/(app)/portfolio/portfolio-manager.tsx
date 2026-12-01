"use client";

import { formatLimit, quotaFullText } from "@/lib/billing/plans";
import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { Pin, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { ArtMedia } from "@/components/art-media";
import { PortfolioUploader } from "@/components/portfolio-uploader";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Disclosure } from "@/components/disclosure";
import { useDict } from "@/lib/i18n/client";
import { removePortfolioItem, saveWorkDetails } from "@/lib/media/actions";

type Item = {
  id: string;
  title: string;
  linkedServiceId: string | null;
  isFeatured: boolean;
  embedRef: string | null;
  url: string | null;
  posterUrl: string | null;
  durationSeconds: number | null;
  contentType: string | null;
  width: number | null;
  height: number | null;
};

type Service = { id: string; title: string; isActive: boolean };

export function PortfolioManager({
  items,
  services,
  max,
}: {
  items: Item[];
  services: Service[];
  max: number;
}) {
  const t = useDict();
  const router = useRouter();
  const atLimit = items.length >= max;

  return (
    <div className="mx-auto w-full max-w-5xl px-4 py-6 lg:py-8">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">{t.nav.portfolio}</h1>
          <p className="tabular text-sm text-muted-foreground">
            {items.length} / {formatLimit(max, t.compare.values.unlimited)}
          </p>
        </div>
      </div>

      {atLimit ? (
        <Card className="mt-5 flex-row items-center gap-3 border-primary/40 bg-primary/5 p-4">
          <p className="flex-1 text-sm">{quotaFullText(t.media)}</p>
        </Card>
      ) : (
        <Disclosure title={t.studio.addWork} open={!items.length || undefined} className="mt-5 rounded-lg border bg-card px-4">
          <PortfolioUploader onDone={() => router.refresh()} />
        </Disclosure>
      )}

      {items.length > 0 ? (
        <div className="mt-6 grid items-start gap-5 sm:grid-cols-2 lg:grid-cols-3">
          {items.map((item) => <Work key={item.id} item={item} services={services} />)}
        </div>
      ) : null}
    </div>
  );
}

function Work({ item, services }: { item: Item; services: Service[] }) {
  const t = useDict();
  const [pending, start] = useTransition();
  const video = item.contentType?.startsWith("video/");

  function save(form: FormData) {
    start(async () => {
      const saved = await saveWorkDetails(item.id, form);
      if (saved) toast.success(t.shop.saved);
      else toast.error(t.error.title);
    });
  }

  function remove() {
    start(async () => {
      await removePortfolioItem(item.id);
      toast.success(t.media.portfolioRemoved);
    });
  }

  return (
    <figure className="group min-w-0 overflow-hidden rounded-lg border bg-card">
      <ArtMedia alt={item.title || t.nav.portfolio} ratio={item.width && item.height ? item.width / item.height : 16 / 9}
        rounded={false} posterUrl={item.posterUrl ?? (video ? null : item.url)}
        videoUrl={video ? item.url : null} embedRef={item.embedRef} durationSeconds={item.durationSeconds} />
      <figcaption>
        <Disclosure className="px-3" title={
          <span className="flex items-center gap-2 break-words">
            {item.isFeatured && <Pin aria-label={t.portfolio.pinned} className="size-4 shrink-0 text-primary" />}
            {item.title || t.portfolio.details}
          </span>
        }>
          <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); save(new FormData(e.currentTarget)); }}>
            <div>
              <Label htmlFor={`title-${item.id}`}>{t.portfolio.workTitle}</Label>
              <Input id={`title-${item.id}`} className="mt-1" name="title" defaultValue={item.title} maxLength={120} />
            </div>
            {services.length > 0 && <div>
              <Label htmlFor={`service-${item.id}`}>{t.portfolio.linkService}</Label>
              <select id={`service-${item.id}`} name="service" defaultValue={item.linkedServiceId ?? ""}
                className="mt-1 min-h-11 w-full rounded-lg border border-input bg-card px-2">
                <option value="">{t.portfolio.noLink}</option>
                {services.map((s) => <option key={s.id} value={s.id}>{s.title}{s.isActive ? "" : ` · ${t.service.inactive}`}</option>)}
              </select>
            </div>}
            <label className="flex min-h-11 items-center gap-2 text-sm">
              <input type="checkbox" name="featured" defaultChecked={item.isFeatured} className="size-4 accent-primary" />
              {t.portfolio.pin}
            </label>
            <div className="flex items-center justify-between gap-2">
              <Button type="submit" size="sm" disabled={pending}>{t.common.save}</Button>
              <Button type="button" size="sm" variant="ghost" disabled={pending} onClick={remove}>
                <Trash2 aria-hidden className="size-4" />{t.common.delete}
              </Button>
            </div>
          </form>
        </Disclosure>
      </figcaption>
    </figure>
  );
}
