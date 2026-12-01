"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useId, useTransition } from "react";
import { ArrowUpRight } from "lucide-react";
import { toast } from "sonner";
import { Card } from "@/components/ui/card";
import { useDict } from "@/lib/i18n/client";
import { shopHref } from "@/lib/routes";
import { setShopCreditHidden } from "./credit-action";

export function ShopCreditControl({ hidden, handle }: { hidden: boolean; handle: string }) {
  const dict = useDict();
  const t = dict.settings.shopCredit;
  const router = useRouter();
  const id = useId();
  const [pending, start] = useTransition();

  function toggle() {
    if (pending) return;
    start(async () => {
      try {
        const result = await setShopCreditHidden(!hidden);
        if (result.ok) { toast.success(hidden ? t.shown : t.hidden); return; }
        toast.error(result.error === "denied" ? t.denied : t.failed);
      } catch { toast.error(t.failed); }
      router.refresh();
    });
  }

  return <Card className="gap-2 p-4 sm:p-5">
    <button type="button" role="switch" aria-checked={hidden} aria-disabled={pending} aria-busy={pending}
      aria-describedby={id} onClick={toggle}
      className="group flex min-h-11 w-full cursor-pointer items-center justify-between gap-4 rounded-md text-start text-base font-semibold focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ring aria-disabled:cursor-wait">
      {dict.compare.rows.badge}
      <span aria-hidden className="flex h-6 w-11 shrink-0 items-center rounded-full border border-muted-foreground bg-muted p-0.5 group-aria-checked:border-primary group-aria-checked:bg-primary">
        <span className="size-4 rounded-full bg-muted-foreground transition-transform motion-reduce:transition-none group-aria-checked:translate-x-5 group-aria-checked:bg-primary-foreground" />
      </span>
    </button>
    <p id={id} className="text-sm text-muted-foreground">{t.description}</p>
    <Link href={shopHref(handle)} className="inline-flex min-h-11 items-center gap-1 self-start rounded text-sm font-medium text-primary hover:underline">
      {dict.settings.shopTheme.visit}<ArrowUpRight aria-hidden className="size-4" />
    </Link>
  </Card>;
}
