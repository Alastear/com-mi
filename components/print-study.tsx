import { Pause, Play } from "lucide-react";
import { cn } from "@/lib/utils";

function loop(index: number) {
  const cx = 161 + index * 2.95;
  const cy = 162 - index * 0.45;
  return { cx, cy, rx: 105, ry: 45, transform: `rotate(${-47 + index * 2.35} ${cx} ${cy})` };
}

/** A two-ink print. The paper and registration marks stay still as the ink moves. */
export function PrintStudy({ className, pauseLabel }: { className?: string; pauseLabel: string }) {
  return (
    <label className={cn("print-study relative block motion-safe:cursor-pointer", className)}>
      <input type="checkbox" aria-label={pauseLabel} className="peer sr-only motion-reduce:hidden print:hidden" />
      <svg aria-hidden focusable="false" viewBox="0 0 460 300" className="block w-full">
        <rect x="14" y="14" width="432" height="272" fill="var(--print-paper)" />
        <path d="M3 14h7m4-11v7m436 4h7M446 3v7M3 286h7m4 4v7m436-11h7m-11 4v7"
          fill="none" stroke="currentColor" strokeWidth="1.2" opacity=".6" />
        <circle className="print-spot" cx="328" cy="89" r="45" fill="var(--print-spot)" />
        <g className="print-weave" fill="none" stroke="var(--print-ink)" strokeWidth="1.9">
          {Array.from({ length: 44 }, (_, i) => <ellipse key={i} {...loop(i)} />)}
          <g className="print-signals" stroke="var(--print-spot)" strokeWidth="3" strokeLinecap="round">
            <ellipse {...loop(6)} pathLength="100" strokeDasharray="2 98" />
            <ellipse {...loop(35)} pathLength="100" strokeDasharray="1 99" />
          </g>
        </g>
        <g fill="none" stroke="currentColor" strokeWidth="1" opacity=".55">
          <circle cx="40" cy="40" r="4" />
          <path d="M32 40h16m-8-8v16m372 213h14m-7-7v14" />
        </g>
        <g transform="translate(34 260)">
          <rect width="12" height="5" fill="var(--print-ink)" />
          <rect x="13" width="12" height="5" fill="var(--print-spot)" />
          <rect x="26" width="12" height="5" fill="currentColor" />
        </g>
      </svg>
      <span aria-hidden className="absolute right-[14%] bottom-[10%] hidden text-muted-foreground motion-safe:block peer-focus-visible:rounded-sm peer-focus-visible:outline-2 peer-focus-visible:outline-offset-4 peer-focus-visible:outline-ring peer-checked:[&_.pause]:hidden peer-checked:[&_.play]:block print:invisible">
        <Pause className="pause size-2.5 md:size-3.5" /><Play className="play hidden size-2.5 md:size-3.5" />
      </span>
    </label>
  );
}
