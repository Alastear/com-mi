import type { ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import { cn } from "@/lib/utils";

/** Native disclosure: keyboard operable and usable before hydration. */
export function Disclosure({ title, children, className, open }: {
  title: ReactNode;
  children: ReactNode;
  className?: string;
  open?: boolean;
}) {
  return (
    <details className={cn("border-t", className)} open={open}>
      <summary className="disclosure-trigger">
        <span>{title}</span>
        <ChevronDown aria-hidden className="size-4 shrink-0 text-muted-foreground" />
      </summary>
      <div className="pb-4">{children}</div>
    </details>
  );
}
