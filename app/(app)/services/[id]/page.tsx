import { notFound } from "next/navigation";
import { requireCreator } from "@/lib/auth-guard";
import { getOwnService } from "@/lib/queries/creator";
import { ServiceEditor } from "./service-editor";
import { BriefEditor } from "./brief-editor";
import { readBriefEditor } from "@/lib/briefs/server";

export default async function EditServicePage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const { user } = await requireCreator();

  const svc = await getOwnService(user.id, id);
  if (!svc) notFound();
  const brief = await readBriefEditor(user.id, svc.creatorPageId, svc.id).catch(() => null);

  return (
    <ServiceEditor
      handle={user.handle ?? ""}
      briefEditor={brief && <BriefEditor key={`${brief.revision}-${brief.access}`} serviceId={svc.id} initial={brief} />}
      service={{
        id: svc.id,
        title: svc.title,
        description: svc.description,
        slug: svc.slug,
        kind: svc.kind,
        mode: svc.mode,
        basePriceCents: svc.basePriceCents,
        deliveryDays: svc.deliveryDays,
        revisionsIncluded: svc.revisionsIncluded,
        depositPercent: svc.depositPercent,
        includes: svc.includes,
        isActive: svc.isActive,
        coverUrl: svc.cover?.url ?? null,
        tiers: svc.tiers.map((t) => ({
          id: t.id,
          label: t.label,
          priceDeltaCents: t.priceDeltaCents,
        })),
        options: svc.options.map((o) => ({
          id: o.id,
          groupLabel: o.groupLabel,
          label: o.label,
          priceDeltaCents: o.priceDeltaCents,
          priceMultiplierBp: o.priceMultiplierBp,
          inputType: o.inputType === "quantity" ? "quantity" : "checkbox",
          maxQuantity: o.maxQuantity,
        })),
      }}
    />
  );
}
