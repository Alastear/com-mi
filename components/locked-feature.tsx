"use client";

import Link from "next/link";
import { ArrowRight, Hammer, Lock } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useDict } from "@/lib/i18n/client";
import { CAPABILITY_SURFACES, capabilityStatus, type CapabilityGroup } from "@/lib/capabilities/registry";
import { cn } from "@/lib/utils";

const availableTool = { listings: "services", analytics: "dashboard" } as const;

/** A planned tool has no customer data to display and nothing to upgrade to. */
export function LockedFeature({ feature }: { feature: keyof typeof availableTool }) {
  const t = useDict();
  const target = availableTool[feature];
  const capabilities = CAPABILITY_SURFACES.nav[`/${feature}`];

  return (
    <section className="mx-auto w-full max-w-4xl px-4 py-8">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-2xl font-semibold">{t.nav[feature]}</h1>
        <ComingSoonBadge capabilities={capabilityStatus(capabilities) === "live" ? undefined : capabilities} />
      </div>
      <p className="my-4 max-w-xl text-muted-foreground">{t[feature].desc}</p>
      <Button asChild variant="outline"><Link href={`/${target}`}>{t.nav[target]}<ArrowRight aria-hidden /></Link></Button>
    </section>
  );
}

/**
 * Public release badge. Without capabilities, retain the legacy "Coming soon" label.
 * With capabilities, internal stays private, beta/paused get their own labels and live hides it.
 * This is presentation only and never grants feature access.
 */
export function ComingSoonBadge({ className, capabilities }: { className?: string; capabilities?: CapabilityGroup }) {
  const t = useDict();
  const status = capabilities ? capabilityStatus(capabilities) : "planned";
  if (status === "live") return null;
  const label = status === "paused" ? t.common.featurePaused : status === "beta" ? t.common.featureBeta : t.common.comingSoon;
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center gap-1 rounded-full border border-dashed border-muted-foreground/40 px-1.5 py-0.5 text-xs font-medium whitespace-nowrap text-muted-foreground",
        className,
      )}
    >
      <Hammer aria-hidden className="size-2.5" />
      {label}
    </span>
  );
}

/** ป้าย "Pro" เล็ก ๆ สำหรับวางข้างเมนูหรือปุ่ม */
export function ProBadge({ className }: { className?: string }) {
  const t = useDict();
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 rounded-full border border-primary/30 bg-primary/10 px-1.5 py-0.5 text-xs font-semibold tracking-wide text-primary uppercase",
        className,
      )}
    >
      <Lock className="size-2.5" />
      {t.plan.pro}
    </span>
  );
}
