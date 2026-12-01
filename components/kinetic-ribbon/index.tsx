"use client";

import { useEffect, useRef } from "react";
import { Pause, Play } from "lucide-react";
import { cn } from "@/lib/utils";
import { drawRibbon, FIELD } from "./draw";

export function KineticRibbon({ className, pauseLabel }: { className?: string; pauseLabel: string }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const pauseRef = useRef<HTMLInputElement>(null);
  const pointer = useRef(0);

  useEffect(() => {
    const canvas = canvasRef.current, pause = pauseRef.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !pause || !ctx) return;

    const motion = window.matchMedia("screen and (prefers-reduced-motion: no-preference)");
    let ink: CanvasGradient, width = 0, time = 0, tilt = 0;
    let inView = false, frame = 0, last: number | null = null;

    // Read layout and theme only on change; the frame loop just draws into the existing surface.
    const refresh = () => {
      const box = canvas.getBoundingClientRect();
      if (!box.width || !box.height) return;
      width = box.width;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = Math.round(width * dpr), h = Math.round(box.height * dpr);
      if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
      ctx.setTransform(w / FIELD.width, 0, 0, h / FIELD.height, 0, 0);
      const css = getComputedStyle(canvas);
      ink = ctx.createLinearGradient(26, 0, 494, 0);
      ink.addColorStop(0.13, css.getPropertyValue("--ribbon-start").trim());
      ink.addColorStop(0.54, css.getPropertyValue("--primary").trim());
      ink.addColorStop(0.87, css.getPropertyValue("--ribbon-end").trim());
      drawRibbon(ctx, ink, width, time, tilt);
      canvas.dataset.ready = "";
    };
    const tick = (now: number) => {
      const dt = last === null ? 0 : now - last;
      if (width && (last === null || dt >= 1000 / 30 - 1)) {
        last = now;
        const step = Math.min(dt / 1000, 0.1);
        time += step;
        tilt += (pointer.current - tilt) * Math.min(1, step * 5);
        drawRibbon(ctx, ink, width, time, tilt);
      }
      frame = requestAnimationFrame(tick);
    };
    const sync = () => {
      cancelAnimationFrame(frame);
      last = null;
      if (inView && !document.hidden && motion.matches && !pause.checked) frame = requestAnimationFrame(tick);
    };

    refresh();
    const size = new ResizeObserver(refresh);
    size.observe(canvas);
    const theme = new MutationObserver(refresh);
    theme.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
    const visibility = new IntersectionObserver(([entry]) => { inView = entry.isIntersecting; sync(); });
    visibility.observe(canvas);
    motion.addEventListener("change", sync);
    document.addEventListener("visibilitychange", sync);
    pause.addEventListener("change", sync);
    return () => {
      cancelAnimationFrame(frame);
      size.disconnect();
      theme.disconnect();
      visibility.disconnect();
      motion.removeEventListener("change", sync);
      document.removeEventListener("visibilitychange", sync);
      pause.removeEventListener("change", sync);
      delete canvas.dataset.ready;
    };
  }, []);

  return (
    <label className={cn("group relative block aspect-[26/15] motion-safe:has-[[data-ready]]:cursor-pointer", className)}
      onPointerMove={event => {
        if (event.pointerType !== "mouse") return;
        const box = event.currentTarget.getBoundingClientRect();
        pointer.current = (event.clientX - box.left) / box.width - (event.clientY - box.top) / box.height;
      }}
      onPointerLeave={() => { pointer.current = 0; }}>
      <canvas ref={canvasRef} width={FIELD.width} height={FIELD.height} aria-hidden="true" className="absolute inset-0 block size-full [mask-image:linear-gradient(90deg,transparent_4%,black_16%,black_84%,transparent_96%)]" />
      <input ref={pauseRef} type="checkbox" aria-label={pauseLabel} className="peer sr-only invisible group-has-[[data-ready]]:visible motion-reduce:hidden print:hidden" />
      <span aria-hidden="true" className="pointer-events-none invisible absolute right-0 bottom-0 grid size-5 place-items-center rounded-full border bg-background text-muted-foreground group-has-[[data-ready]]:visible group-hover:text-foreground peer-checked:[&_.pause]:hidden peer-checked:[&_.play]:block peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-ring motion-reduce:hidden md:size-7 print:hidden">
        <Pause className="pause size-2.5 fill-current md:size-3" /><Play className="play hidden size-2.5 fill-current md:size-3" />
      </span>
    </label>
  );
}
