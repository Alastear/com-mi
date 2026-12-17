import { ArtImage } from "@/components/art-image";
import { Card } from "@/components/ui/card";
import { RefreshDeadline } from "@/components/refresh-deadline";
import { intlLocale } from "@/lib/format";
import type { Locale } from "@/lib/i18n/config";
import { fill, getDictionary } from "@/lib/i18n/dictionaries";
import type { Contract } from "@/lib/listings/server";

export function ListingContract({ value, locale, creator = false }: { value: Contract; locale: Locale; creator?: boolean }) {
  const t = getDictionary(locale);
  const s = t.sale;
  const when = new Intl.DateTimeFormat(intlLocale(locale), {
    timeZone: "Asia/Bangkok", dateStyle: "medium", timeStyle: "short",
  }).format(new Date(value.expires));
  return <Card className={`${creator ? "" : "mt-4"} gap-3 p-4 text-sm wrap-anywhere sm:p-5`}>
    <div className="flex items-center gap-3">
      {value.url && <ArtImage src={value.url} alt="" className="size-16 shrink-0 [&>img]:object-contain" />}
      <div className="min-w-0">
        <p className="text-muted-foreground">{s[value.kind]} · {fill(s.slot, { n: value.slot })}</p>
        <h2 className="font-semibold">{value.title}</h2>
        <p>{fill(s.timing, { n: value.delivery_days })}</p>
      </div>
    </div>
    {value.pending ? <p role="status" className="rounded-lg bg-muted p-3">
        {creator ? s.review : s.pending}
        {creator && <a className="mt-2 block font-medium underline" href="#payment">{s.reviewLink}</a>}
      </p>
      : value.awaiting && !value.elapsed && <p className="rounded-lg bg-primary/10 p-3 font-medium">
        {fill(creator ? s.buyerDeadline : s.deadline, { when })}<RefreshDeadline remaining={value.remaining} />
        {!creator && <a className="mt-2 block underline" href="#payment">{s.paymentLink}</a>}
      </p>}
    <details>
      <summary className="cursor-pointer font-medium">{s.contract}</summary>
      <p className="mt-2 whitespace-pre-wrap">{value.description}</p>
      <p className="mt-3 font-medium">{s.rights}</p>
      <p className="whitespace-pre-wrap">{value.rights}</p>
      {value.shopTerms.length > 0 && <>
        <p className="mt-3 font-medium">{t.creator.tosTitle}</p>
        <ul className="list-disc space-y-1 ps-5">
          {value.shopTerms.map((term, i) => <li key={i} className="whitespace-pre-wrap">{term}</li>)}
        </ul>
      </>}
    </details>
  </Card>;
}
