"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useId, useState, useTransition } from "react";
import { ArrowUpRight, Check, Monitor, Smartphone } from "lucide-react";
import { toast } from "sonner";
import { ArtAvatar, ArtImage } from "@/components/art-image";
import { ShopAccentSwatch, ShopThemeSurface } from "@/components/shop-theme-surface";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useDict } from "@/lib/i18n/client";
import { shopHref } from "@/lib/routes";
import { DEFAULT_SHOP_THEME, presetTheme, sameShopTheme, SHOP_ACCENTS, SHOP_PRESETS, type ShopTheme } from "@/lib/shop/theme";
import { saveShopTheme } from "./theme-action";

type ShopSample = { name: string; handle: string; tagline: string; avatar: string | null; image: string | null; title: string };
type Feedback = "" | "conflict" | "denied" | "failed";

export function ShopThemeEditor({ initial, revision, customAccent, shop }: { initial: ShopTheme; revision: string; customAccent: boolean; shop: ShopSample }) {
  const dict = useDict();
  const router = useRouter();
  const t = dict.settings.shopTheme;
  const id = useId();
  const [saved, setSaved] = useState({ theme: initial, revision });
  const [draft, setDraft] = useState(initial);
  const [mobile, setMobile] = useState(false);
  const [feedback, setFeedback] = useState<Feedback>("");
  const [pending, start] = useTransition();
  const changed = !sameShopTheme(draft, saved.theme);
  const stale = feedback === "conflict" || feedback === "denied";

  function edit(next: ShopTheme) {
    setDraft(next);
    if (!stale) setFeedback("");
  }

  function reload() {
    // If access was restored with the same revision, refresh won't remount the editor.
    setDraft(saved.theme);
    setFeedback("");
    start(() => router.refresh());
  }

  function submit() {
    if (pending || stale || !changed) return;
    start(async () => {
      try {
        const result = await saveShopTheme({ theme: draft, revision: saved.revision });
        if (result.ok) {
          setSaved({ theme: draft, revision: result.revision });
          setFeedback("");
          toast.success(t.saved);
        } else setFeedback(result.error === "invalid" ? "failed" : result.error);
      } catch { setFeedback("failed"); }
    });
  }

  return <Card className="min-w-0 gap-5 p-4 sm:p-5">
    <header>
      <h2 className="text-lg font-semibold">{dict.settings.themeTitle}</h2>
      <p className="text-sm text-muted-foreground">{customAccent ? t.intro : t.presetIntro}</p>
    </header>

    <form onSubmit={event => { event.preventDefault(); submit(); }} className="min-w-0 space-y-5">
      <div className="flex flex-wrap items-start gap-x-5 gap-y-3">
        <div className="min-w-0 flex-[1_1_10rem]">
          <Label htmlFor={`${id}-preset`}>{t.preset}</Label>
          <Select value={draft.preset} disabled={pending || stale} onValueChange={value => {
            const preset = SHOP_PRESETS.find(p => p === value);
            if (preset) edit(presetTheme(preset));
          }}>
            <SelectTrigger id={`${id}-preset`} className="mt-2 w-full"><SelectValue>{t.presets[draft.preset]}</SelectValue></SelectTrigger>
            <SelectContent>{SHOP_PRESETS.map(p => <SelectItem key={p} value={p}>{t.presets[p]}</SelectItem>)}</SelectContent>
          </Select>
        </div>
        {customAccent && <fieldset disabled={pending || stale} className="min-w-0 flex-[2_1_16rem]">
          <legend className="text-sm font-medium">{t.accent}</legend>
          <div className="mt-2 flex flex-wrap gap-2">
            {SHOP_ACCENTS.map(accent => <label key={accent} className="relative cursor-pointer">
              <input type="radio" name={`${id}-accent`} value={accent} checked={draft.accent === accent}
                onChange={() => edit({ ...draft, accent })} className="peer sr-only" />
              <span className="flex min-h-11 items-center gap-2 rounded-lg border px-2.5 text-sm peer-checked:border-primary peer-checked:bg-accent peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-ring peer-disabled:opacity-50">
                <ShopAccentSwatch accent={accent} />{t.accents[accent]}
                {draft.accent === accent && <Check aria-hidden className="size-3.5" />}
              </span>
            </label>)}
          </div>
        </fieldset>}
      </div>

      <figure className="min-w-0">
        <figcaption className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <span className="text-sm font-medium">{t.preview}</span>
          <div role="group" aria-label={t.previewSize} className="flex flex-wrap gap-1">
            <Button type="button" size="sm" variant={mobile ? "ghost" : "secondary"} aria-pressed={!mobile} onClick={() => setMobile(false)}><Monitor aria-hidden />{t.desktop}</Button>
            <Button type="button" size="sm" variant={mobile ? "secondary" : "ghost"} aria-pressed={mobile} onClick={() => setMobile(true)}><Smartphone aria-hidden />{t.mobile}</Button>
          </div>
        </figcaption>
        <div className="rounded-xl border bg-muted/45 p-2 sm:p-3">
          <ShopThemeSurface theme={draft} className={`@container mx-auto w-full rounded-lg border ${mobile ? "max-w-72" : ""}`}>
            <div className="grid min-w-0 items-center gap-4 p-4 @min-[25rem]:grid-cols-[1.25fr_1fr] @min-[25rem]:p-5">
              <div className="min-w-0 space-y-2">
                <ArtAvatar alt={shop.name} src={shop.avatar} className="size-10" />
                <div className="[overflow-wrap:anywhere]"><p className="text-xl font-semibold">{shop.name}</p><p className="text-xs text-muted-foreground">@{shop.handle}</p></div>
                {shop.tagline && <p className="line-clamp-2 text-sm text-muted-foreground [overflow-wrap:anywhere]">{shop.tagline}</p>}
                <span className="inline-block rounded-md bg-primary px-3 py-1 text-sm font-medium text-primary-foreground">{dict.creator.portfolioTitle}</span>
              </div>
              <div className="min-w-0 overflow-hidden rounded-lg border bg-card text-card-foreground">
                <ArtImage alt="" src={shop.image} rounded={false} ratio={2.3} />
                <p className="truncate px-3 py-2 text-sm font-medium">{shop.title || dict.creator.portfolioTitle}</p>
              </div>
            </div>
          </ShopThemeSurface>
        </div>
      </figure>

      <div className="flex flex-wrap gap-2 [&>[data-slot=button]]:max-w-full [&>[data-slot=button]]:whitespace-normal">
        <Button type="submit" disabled={pending || stale || !changed}>{pending ? dict.common.loading : t.save}</Button>
        <Button type="button" variant="outline" disabled={pending || stale || sameShopTheme(draft, DEFAULT_SHOP_THEME)} onClick={() => edit(DEFAULT_SHOP_THEME)}>{t.reset}</Button>
        <Button asChild variant="ghost"><Link href={shopHref(shop.handle)}>{t.visit}<ArrowUpRight aria-hidden /></Link></Button>
      </div>
      <p role="status" className="text-sm empty:hidden">{feedback ? t[feedback] : changed ? t.draft : ""}
        {stale && <> · <button type="button" disabled={pending} onClick={reload} className="text-primary underline">{t.reload}</button></>}
      </p>
    </form>
    <p className="text-xs text-muted-foreground">{t.fallback}</p>
  </Card>;
}
