"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";

/** Refresh payment controls at the server's deadline, including after a backgrounded tab resumes. */
export function RefreshDeadline({ remaining }: { remaining: number }) {
  const router = useRouter();
  useEffect(() => {
    if (remaining <= 0) return;
    const timer = window.setTimeout(() => router.refresh(), remaining);
    return () => window.clearTimeout(timer);
  }, [remaining, router]);
  return null;
}
