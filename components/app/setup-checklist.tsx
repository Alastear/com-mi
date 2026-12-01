import Link from "next/link";
import { ArrowRight, Check, Circle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Disclosure } from "@/components/disclosure";
import { dynamicHref } from "@/lib/routes";
import { getDictionary } from "@/lib/i18n/dictionaries";
import type { Locale } from "@/lib/i18n/config";
import type { SetupProgress } from "@/lib/queries/setup";

export function SetupChecklist({
  progress,
  locale,
}: {
  progress: SetupProgress;
  locale: Locale;
}) {
  const t = getDictionary(locale);

  return (
    <Card className="mt-6 gap-2 px-4 py-3 sm:px-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm font-medium">{t.shop.unpublishedNotice}</p>
        <Button asChild size="sm" variant="outline"><Link href="/shop">{t.setup.steps.publish}<ArrowRight aria-hidden /></Link></Button>
      </div>

      <Disclosure title={`${t.studio.checklist} (${t.common.optional})`}>
        <ul className="grid gap-x-4 sm:grid-cols-2">
          {progress.steps.map((step) => <li key={step.id}>
            <Link href={dynamicHref(step.href)} className="flex min-h-11 items-center gap-2 rounded-md px-2 py-1 text-sm hover:bg-muted">
              {step.done ? <Check aria-label={t.common.yes} className="size-4 shrink-0 text-success" /> : <Circle aria-hidden className="size-4 shrink-0 text-muted-foreground" />}
              <span className={step.done ? "text-muted-foreground line-through" : undefined}>{t.setup.steps[step.id]}</span>
            </Link>
          </li>)}
        </ul>
      </Disclosure>
    </Card>
  );
}
