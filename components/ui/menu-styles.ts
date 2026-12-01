/** Shared chrome for form choices and action menus; Radix owns focus and positioning. */
export const menuPanel = "z-50 rounded-lg border border-border bg-popover p-1 text-popover-foreground shadow-md outline-none motion-safe:duration-100 motion-safe:data-open:animate-in motion-safe:data-open:fade-in-0 motion-safe:data-open:zoom-in-95"
export const menuRow = "relative flex min-h-11 min-w-0 cursor-pointer items-center gap-2 rounded-md px-2.5 py-1.5 text-sm outline-none select-none data-[highlighted]:bg-accent data-[highlighted]:text-accent-foreground data-disabled:pointer-events-none data-disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4"
export const menuChoice = "pr-9 data-[state=checked]:font-medium data-[state=checked]:text-primary"
