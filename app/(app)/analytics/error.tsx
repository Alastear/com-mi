"use client";
import { Button } from "@/components/ui/button";
import { useDict } from "@/lib/i18n/client";

export default function AnalyticsError({ retry }: { retry: () => void }) {
  const t = useDict();
  return <section role="alert" className="mx-auto w-full max-w-5xl space-y-4 px-4 py-8">
    <h2 className="font-semibold">{t.analytics.error}</h2>
    <Button onClick={retry}>{t.error.retry}</Button>
  </section>;
}
