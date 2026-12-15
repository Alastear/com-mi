"use client";

import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { useDict } from "@/lib/i18n/client";
import { retryRequestEmail } from "@/lib/notifications/outbox/actions";

export function RetryEmail({ id, generation }: { id: string; generation: number }) {
  const t = useDict().outbox;
  const router = useRouter();
  const [pending, start] = useTransition();
  return <Button type="button" variant="outline" disabled={pending} aria-busy={pending}
    className="min-h-11" onClick={() => start(async () => {
      try {
        if (await retryRequestEmail(id, generation)) toast.success(t.queued);
        else toast.error(t.changed);
      } catch { toast.error(t.failed); }
      router.refresh();
    })}>{t.retry}</Button>;
}
