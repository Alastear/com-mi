import { Card } from "@/components/ui/card";
import { ReferenceList } from "@/components/reference-list";
import { getDb } from "@/lib/db";
import { formatDate } from "@/lib/format";
import { getLocale } from "@/lib/i18n/server";
import { fill, getDictionary } from "@/lib/i18n/dictionaries";
import { referenceStoreReady, referenceViewer } from "@/lib/references/server";
import { orderFilesSql } from "@/lib/references/sql";
import type { ReferenceFile } from "@/lib/references/rules";

export async function OrderReferences({ orderId }: { orderId: string }) {
  const v = await referenceViewer();
  if (!v || !await referenceStoreReady()) return null;
  const {rows} = await getDb().execute<ReferenceFile & {expires_at:string|null}>(orderFilesSql(orderId,v));
  if (!rows.length) return null;
  const locale = await getLocale(), t = getDictionary(locale).references;
  return <Card className="gap-2 p-5">
    <h2 className="font-medium">{t.title}</h2><ReferenceList files={rows} labels={t} />
    <p className="text-xs text-muted-foreground">{rows[0].expires_at
      ? fill(t.expiredOn,{date:formatDate(rows[0].expires_at,locale)}) : t.orderHint}</p>
  </Card>;
}
