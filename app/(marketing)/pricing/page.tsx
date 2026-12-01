import type { Metadata } from "next";
import { PricingClient } from "./pricing-client";
import { getDict } from "@/lib/i18n/server";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getDict();
  return { title: t.nav.pricing, description: t.pricing.betaNote };
}

export default function PricingPage() {
  return <PricingClient />;
}
