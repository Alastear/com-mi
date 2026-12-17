"use client";

import Link from "next/link";
import { Logo } from "@/components/brand";
import { useDict } from "@/lib/i18n/client";

export function SiteFooter() {
  const t = useDict();

  return (
    <footer className="glass-panel mt-auto border-t">
      <div className="page-width flex flex-col gap-2 py-5 sm:flex-row sm:items-center">
        <Logo />
        <nav aria-label={t.nav.footer} className="flex flex-wrap gap-x-5 gap-y-2 text-sm text-muted-foreground sm:ml-auto">
          <Link href="/pricing" className="hover:text-foreground">
            {t.nav.pricing}
          </Link>
          <Link href="/explore" className="hover:text-foreground">
            {t.nav.explore}
          </Link>
          <Link href="/legal/terms" className="hover:text-foreground">
            {t.legal.terms}
          </Link>
          <Link href="/legal/privacy" className="hover:text-foreground">
            {t.legal.privacy}
          </Link>
        </nav>
      </div>
    </footer>
  );
}
