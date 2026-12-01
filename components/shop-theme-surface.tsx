import type { ReactNode } from "react";
import type { ShopTheme } from "@/lib/shop/theme";
import { cn } from "@/lib/utils";
import styles from "./shop-theme.module.css";

export function ShopThemeSurface({ theme, children, className }: { theme: ShopTheme; children: ReactNode; className?: string }) {
  return <div data-shop-preset={theme.preset} data-shop-accent={theme.accent} className={cn(styles.surface, styles.palette, className)}>{children}</div>;
}

export function ShopAccentSwatch({ accent }: { accent: ShopTheme["accent"] }) {
  return <span aria-hidden data-shop-accent={accent} className={cn(styles.palette, "size-4 shrink-0 rounded-full bg-primary")} />;
}
