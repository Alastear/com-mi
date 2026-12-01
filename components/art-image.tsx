import type { ReactNode } from "react";
import { Image as ImageIcon } from "lucide-react";
import { cn } from "@/lib/utils";

type ArtImageProps = {
  alt: string;
  className?: string;
  ratio?: number | null;
  rounded?: boolean;
  src?: string | null;
  children?: ReactNode;
};

/** Leave empty media visibly empty. Only an uploaded asset represents the artist's work. */
export function ArtImage({ alt, className, ratio = 1, rounded = true, src, children }: ArtImageProps) {
  return (
    <div className={cn("relative isolate grid place-items-center overflow-hidden bg-muted", rounded && "rounded-lg", className)}
      style={ratio ? { aspectRatio: ratio } : undefined}>
      {src ? (
        // eslint-disable-next-line @next/next/no-img-element -- uploads are already resized; optimization is disabled
        <img src={src} alt={alt} loading="lazy" decoding="async" className="absolute inset-0 size-full object-cover" />
      ) : <ImageIcon aria-hidden className="size-5 text-muted-foreground/55" strokeWidth={1.4} />}
      {children}
    </div>
  );
}

export function ArtAvatar({ alt, className, src }: Pick<ArtImageProps, "alt" | "className" | "src">) {
  const initial = alt.trim().match(/^\P{M}\p{M}*/u)?.[0];
  return (
    <div className={cn("relative grid shrink-0 place-items-center overflow-hidden rounded-full bg-secondary font-medium text-secondary-foreground", className)}>
      {src ? (
        // eslint-disable-next-line @next/next/no-img-element -- user-hosted avatar
        <img src={src} alt={alt} referrerPolicy="no-referrer" loading="lazy" decoding="async" className="absolute inset-0 size-full object-cover" />
      ) : <span aria-hidden>{initial?.toLocaleUpperCase()}</span>}
    </div>
  );
}
