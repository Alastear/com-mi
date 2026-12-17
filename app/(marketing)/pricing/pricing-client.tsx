"use client";

import Link from "next/link";
import { useState } from "react";
import { Check, Minus } from "lucide-react";
import { Disclosure } from "@/components/disclosure";
import { ComingSoonBadge } from "@/components/locked-feature";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { useLocale } from "@/lib/i18n/client";
import type { Dictionary } from "@/lib/i18n/dictionaries";
import { formatMoney } from "@/lib/format";
import {
  COMPARISON,
  PLANS,
  PRO_BULLETS,
  type CompareValue,
  type ComparisonGroup,
} from "@/lib/billing/plans";
import { cn } from "@/lib/utils";

type Cycle = "monthly" | "yearly";

export function PricingClient() {
  const { t, locale } = useLocale();
  const [cycle, setCycle] = useState<Cycle>("monthly");

  const proPrice =
    cycle === "monthly" ? PLANS.pro.priceCentsMonthly : PLANS.pro.priceCentsYearly;

  // Cards show what is available today. Planned features retain their labels in the comparison.
  const tiers = [
    {
      id: "free" as const,
      name: t.plan.free,
      desc: t.plan.freeDesc,
      price: 0,
      highlight: false,
      bullets: Object.values(t.pricing.freeBullets),
    },
    {
      id: "pro" as const,
      name: t.plan.pro,
      desc: t.plan.proDesc,
      price: proPrice,
      highlight: true,
      bullets: PRO_BULLETS.filter((b) => !b.soon).map((b) => t.pricing.proBullets[b.key]),
    },
  ];

  return (
    <div className="page-width py-10 sm:py-14">
      <div className="text-center">
        <h1 className="text-3xl font-semibold tracking-tight sm:text-4xl">{t.pricing.title}</h1>
        <p className="mx-auto mt-3 max-w-lg text-muted-foreground">{t.pricing.subtitle}</p>
        {/* คำอธิบายช่วงเบต้าอยู่บนสุด ก่อนที่คนจะไปเห็นตัวเลขในการ์ด */}
        <p className="mx-auto mt-4 max-w-xl rounded-xl border border-primary/30 bg-primary/5 px-4 py-3 text-sm">
          {t.pricing.betaNote}
        </p>
      </div>

      {/* สลับรายเดือน / รายปี */}
      <div className="mt-8 flex justify-center">
        <div
          role="group"
          aria-label={t.pricing.title}
          className="glass-panel inline-flex items-center gap-1 rounded-full border p-1"
        >
          {(["monthly", "yearly"] as const).map((c) => (
            <button
              key={c}
              type="button"
              aria-pressed={cycle === c}
              onClick={() => setCycle(c)}
              className={cn(
                "min-h-11 rounded-full px-4 py-1.5 text-sm font-medium transition-colors",
                cycle === c
                  ? "bg-primary text-primary-foreground"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              {c === "monthly" ? t.pricing.monthly : t.pricing.yearly}
            </button>
          ))}
        </div>
      </div>

      {/* การ์ดแพ็กเกจ */}
      <div className="mx-auto mt-10 grid max-w-3xl gap-5 sm:grid-cols-2">
        {tiers.map((tier) => (
          <Card
            key={tier.id}
            className={cn(
              // Card ของ shadcn มี overflow-hidden ติดมา → badge ที่ -top-2.5 จะโดนตัดครึ่ง
              // ต้อง overflow-visible เพื่อให้ป้าย "แนะนำ" ลอยพ้นขอบการ์ดได้
              "relative gap-0 overflow-visible p-6",
              tier.highlight && "border-primary/50 ring-1 ring-primary/25",
            )}
          >
            {tier.highlight && (
              <Badge className="absolute -top-2.5 left-6 gap-1">
                {t.pricing.betaBadge}
              </Badge>
            )}

            <p className="text-lg font-semibold">{tier.name}</p>
            <p className="mt-1 text-sm text-muted-foreground">{tier.desc}</p>

            {/*
              ช่วงเบต้า: ทุกแพ็กเกจฟรีจริง ๆ จึงโชว์ "ทดลองใช้ฟรี" เป็นราคาหลัก
              แล้วเก็บตัวเลขจริงไว้เป็นบรรทัดรอง — ไม่ใช่ขีดฆ่าเพื่อให้ดูเหมือนลดราคา
              เพราะยังไม่มีใครเคยจ่ายราคานั้น การขีดฆ่าจึงเป็นการอ้างส่วนลดที่ไม่มีอยู่จริง

              ปุ่มพาไป /dashboard เหมือนเดิมและตอนนี้ตรงกับความจริงแล้ว — ยังไม่มีอะไรให้จ่าย
              (ก่อนหน้านี้เขียนว่า "เลือกแพ็กเกจนี้" ทั้งที่กดแล้วไม่มีอะไรเกิดขึ้น)
            */}
            {/*
              บล็อกราคาสูงเท่ากันทั้งสองการ์ดเพื่อให้ปุ่มอยู่ระนาบเดียวกัน
              Pro มีบรรทัด "ราคาหลังหมดช่วงเบต้า" ส่วน Free ไม่มี — ถ้าไม่กันที่ไว้
              ปุ่มของ Free จะลอยสูงกว่าและอ่านแล้วเหมือนสองการ์ดคนละชุด
              กันที่ด้วย min-h ไม่ใช่ใส่บรรทัดเปล่า เพราะบรรทัดเปล่าโปรแกรมอ่านหน้าจอจะอ่านออกมาด้วย
            */}
            <div className="mt-5 flex min-h-20 flex-col justify-start">
              <p className="tabular flex items-baseline gap-1">
                {/*
                  Free ฟรีถาวรอยู่แล้ว เขียนว่า "ทดลองใช้ฟรี" จะกลายเป็นบอกว่าเดี๋ยวจะหมดอายุ
                  ช่วงเบต้าจึงมีผลกับแพ็กเกจที่มีราคาเท่านั้น
                */}
                <span className="text-3xl font-semibold">
                  {tier.price > 0 ? t.pricing.betaPrice : formatMoney(0, "THB", locale)}
                </span>
              </p>
              {tier.price > 0 ? (
                <p className="tabular mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted-foreground">
                  <span>
                    {t.pricing.betaLater} {formatMoney(tier.price, "THB", locale)}
                    {cycle === "monthly" ? t.pricing.perMonth : t.pricing.perYear}
                  </span>
                  {/* ป้ายส่วนลดอยู่ติดกับราคาที่มันลด ไม่ใช่ลอยอยู่ข้างปุ่มสลับ */}
                  {cycle === "yearly" ? (
                    <Badge variant="secondary">{t.pricing.yearlyBadge}</Badge>
                  ) : null}
                </p>
              ) : null}
            </div>

            <Button
              asChild
              className="mt-5 w-full"
              variant={tier.highlight ? "default" : "outline"}
            >
              <Link href="/dashboard">{t.pricing.betaCta}</Link>
            </Button>

            <ul className="mt-6 space-y-2.5 text-sm">
              {tier.bullets.map((text) => (
                <li key={text} className="flex gap-2.5">
                  <Check aria-hidden className="mt-0.5 size-4 shrink-0 text-success" />
                  <span>{text}</span>
                </li>
              ))}
            </ul>
          </Card>
        ))}
      </div>

      {/* ตารางเปรียบเทียบ */}
      <Disclosure title={t.studio.compare} className="mx-auto mt-8 max-w-3xl border-y">
        <div tabIndex={0} role="region" aria-label={t.studio.compare} className="overflow-x-auto">
          <table className="w-full table-fixed border-separate border-spacing-0 text-sm wrap-anywhere max-[360px]:text-[13px] sm:table-auto">
            <thead>
              <tr>
                <th className="sticky left-0 bg-background pb-3 text-left font-medium"><span className="sr-only">{t.studio.compare}</span></th>
                <th className="w-1/4 pb-3 text-center font-medium sm:w-28">{t.plan.free}</th>
                <th className="w-1/4 pb-3 text-center font-medium text-primary sm:w-28">{t.plan.pro}</th>
              </tr>
            </thead>
            <tbody>
              {COMPARISON.map((group) => (
                <ComparisonRows key={group.key} group={group} t={t} />
              ))}
            </tbody>
          </table>
        </div>
      </Disclosure>

      {/* FAQ */}
      <div className="mx-auto mt-16 max-w-2xl">
        <h2 className="text-xl font-semibold tracking-tight">{t.pricing.faqTitle}</h2>
        <div className="mt-4">
          {[
            { q: t.pricing.noEscrowQ, a: t.pricing.noEscrowA },
            { q: t.pricing.freeLimitQ, a: t.pricing.freeLimitA },
            { q: t.pricing.downgradeQ, a: t.pricing.downgradeA },
          ].map((f) => (
            <Disclosure key={f.q} title={f.q}>
              <p className="text-sm leading-relaxed text-muted-foreground">{f.a}</p>
            </Disclosure>
          ))}
        </div>
      </div>
    </div>
  );
}

function ComparisonRows({
  group,
  t,
}: {
  group: ComparisonGroup;
  t: Dictionary;
}) {
  return (
    <>
      <tr>
        <td colSpan={3} className="pt-6 pb-2">
          <span className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
            {t.compare.groups[group.key]}
          </span>
        </td>
      </tr>
      {/*
        แถว `soon` ยังโชว์ค่าตามแผนไว้ (เป็น roadmap ให้เห็นว่าจะได้อะไร) แต่จางลง
        และมีป้ายติดชื่อแถว — เครื่องหมายถูกเฉย ๆ ในตารางราคาอ่านว่า "มีแล้ว"
      */}
      {group.rows.map((row) => (
        <tr key={row.key} className="border-t">
          <td className="sticky left-0 bg-background border-t py-2.5 pr-2 sm:pr-4">
            <span
              className={cn(
                "flex flex-wrap items-center gap-x-2 gap-y-1",
                row.soon && "text-muted-foreground",
              )}
            >
              {t.compare.rows[row.key]}
              {row.soon ? <ComingSoonBadge capabilities={row.capabilities} /> : null}
            </span>
          </td>
          <td className={cn("border-t py-2.5 text-center", row.soon && "opacity-50")}>
            <Cell value={row.free} t={t} />
          </td>
          <td className={cn("border-t py-2.5 text-center", row.soon && "opacity-50")}>
            <Cell value={row.pro} t={t} />
          </td>
        </tr>
      ))}
    </>
  );
}

function Cell({ value, t }: { value: CompareValue; t: Dictionary }) {
  if (value === true)
    return <Check className="mx-auto size-4 text-success" aria-label={t.common.yes} />;
  if (value === false)
    return <Minus className="mx-auto size-4 text-muted-foreground/50" aria-label={t.common.no} />;

  const label = typeof value === "string" ? value : t.compare.values[value.t];
  return <span className="tabular text-muted-foreground">{label}</span>;
}
