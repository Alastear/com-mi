/** A two-ink study in folded lines. Decorative print, never presented as a portfolio item. */
export function PrintStudy({ className }: { className?: string }) {
  return (
    <svg aria-hidden focusable="false" viewBox="0 0 460 300" className={className}>
      <rect x="14" y="14" width="432" height="272" fill="var(--print-paper)" />
      <path d="M3 14h7m4-11v7m436 4h7M446 3v7M3 286h7m4 4v7m436-11h7m-11 4v7"
        fill="none" stroke="currentColor" strokeWidth="1.2" opacity=".6" />
      <circle cx="328" cy="89" r="45" fill="var(--print-spot)" />
      <g fill="none" stroke="var(--print-ink)" strokeWidth="1.9">
        {Array.from({ length: 44 }, (_, i) => {
          const x = 161 + i * 2.95;
          const y = 162 - i * 0.45;
          return <ellipse key={i} cx={x} cy={y} rx="105" ry="45" transform={`rotate(${-47 + i * 2.35} ${x} ${y})`} />;
        })}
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
  );
}
