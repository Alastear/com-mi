"use client";

import { useEffect } from "react";
import { ThemeProvider, useTheme } from "next-themes";
import { TooltipProvider } from "@/components/ui/tooltip";
import { LocaleProvider } from "@/lib/i18n/client";
import type { Locale } from "@/lib/i18n/config";

// Freeze an explicitly saved “system” choice before next-themes paints the page.
const migrateTheme = `try {
  if (localStorage.getItem("theme") === "system") {
    localStorage.setItem("theme", matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
  }
} catch {}`;

function BrowserThemeColor() {
  const { theme } = useTheme();
  useEffect(() => {
    // A route's viewport metadata is replaced on navigation; this tag belongs to the theme.
    const tag = document.createElement("meta");
    tag.name = "theme-color";
    tag.content = getComputedStyle(document.documentElement).getPropertyValue("--background").trim();
    document.head.append(tag);
    return () => tag.remove();
  }, [theme]);
  return null;
}

export function Providers({
  locale,
  children,
}: {
  locale: Locale;
  children: React.ReactNode;
}) {
  return (
    <>
      <script dangerouslySetInnerHTML={{ __html: migrateTheme }} />
      <ThemeProvider attribute="class" defaultTheme="light" enableSystem={false} disableTransitionOnChange>
        <BrowserThemeColor />
        <LocaleProvider locale={locale}>
          <TooltipProvider delayDuration={200}>{children}</TooltipProvider>
        </LocaleProvider>
      </ThemeProvider>
    </>
  );
}
