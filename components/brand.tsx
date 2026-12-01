import Link from "next/link";
import type { Route } from "next";
import { cn } from "@/lib/utils";
import { SITE_NAME } from "@/lib/site";

/**
 * โลโก้ com-mi — เวกเตอร์ที่แกะจาก public/logo-exp.png
 *
 * เรขาคณิตวัดจากต้นฉบับจริง (หน่วยใน viewBox 24×24):
 *   รัศมีกึ่งกลางเส้น 9 · ความหนาเส้น 4 (= 0.45R) · ปลายมน
 *   ช่องเปิด 120° จาก 326° ถึง 86° (0° = ขวา, เพิ่มตามเข็มเพราะแกน y ชี้ลง)
 *   จุด: offset (0.595R, 0.214R) จากศูนย์กลาง, รัศมี 0.8 × ความหนาเส้น
 *
 * ไฟล์ standalone อยู่ที่ public/logo.svg (ใช้กับ favicon / og / ที่อื่น)
 */
export function LogoMark({
  className,
  mono = false,
}: {
  className?: string;
  /** Use the surrounding text colour instead of the brand accent. */
  mono?: boolean;
}) {
  return (
    <svg viewBox="0 0 24 24" className={cn("size-6", !mono && "text-primary", className)} aria-hidden>
      <path
        d="M19.46 6.97A9 9 0 1 0 12.63 20.98"
        fill="none"
        stroke="currentColor"
        strokeWidth="4"
        strokeLinecap="round"
      />
      <circle cx="17.36" cy="13.93" r="3.19" fill="currentColor" />
    </svg>
  );
}

export function Logo({
  className,
  href = "/",
  showWordmark = true,
}: {
  className?: string;
  href?: Route;
  showWordmark?: boolean;
}) {
  return (
    <Link
      href={href}
      className={cn("inline-flex min-h-11 items-center gap-2 text-xl font-semibold tracking-tight", className)}
    >
      <LogoMark />
      {showWordmark ? <span>{SITE_NAME}</span> : <span className="sr-only">{SITE_NAME}</span>}
    </Link>
  );
}
