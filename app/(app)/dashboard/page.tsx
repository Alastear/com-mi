import Link from "next/link";
import { AlertTriangle, ArrowRight, Clock, Inbox, TrendingUp, LayoutList, Send, Images, Wallet, CheckCircle2 } from "lucide-react";
import { Disclosure } from "@/components/disclosure";
import { UserAvatar } from "@/components/user-avatar";
import { OrderStatusPill } from "@/components/status-pill";
import { CopyLinkButton } from "@/components/copy-link-button";

import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Progress } from "@/components/ui/progress";
import { requireCreator } from "@/lib/auth-guard";
import { listOrdersForBoard } from "@/lib/queries/orders";
import { getCreatorStats, getSetupProgress } from "@/lib/queries/setup";
import { ensureShop } from "@/lib/shop/ensure";
import { SetupChecklist } from "@/components/app/setup-checklist";
import { ACTIVE_STATUSES, type OrderStatus } from "@/lib/types";
import { dueState } from "@/lib/orders/lifecycle";
import { receivedByCurrency } from "@/lib/payments/money";
import { receiptLabel } from "@/lib/analytics/report";
import { daysUntil, formatBytes, formatMoney, formatRelative } from "@/lib/format";
import { getLocale } from "@/lib/i18n/server";
import { fill, getDictionary } from "@/lib/i18n/dictionaries";
import { formatLimit, isUnlimited, planDisplay, PLANS } from "@/lib/billing/plans";
import { currentPlan } from "@/lib/capabilities/policy";
import { cn } from "@/lib/utils";
import { orderHref, shopHref } from "@/lib/routes";
import { shopUrl } from "@/lib/site";

export default async function DashboardPage() {
  const locale = await getLocale();
  const t = getDictionary(locale);
  const { user } = await requireCreator();
  const pageId = await ensureShop(user.id, user.handle);

  const [allOrders, progress, usage] = await Promise.all([
    listOrdersForBoard(user.id),
    getSetupProgress(user.id),
    getCreatorStats(user.id, pageId),
  ]);

  const shopPageHref = user.handle ? shopHref(user.handle) : "/onboarding";

  const active = allOrders.filter((o) => ACTIVE_STATUSES.includes(o.status as OrderStatus));
  const newRequests = active.filter((o) => o.status === "requested");
  const inProgress = active.filter((o) => o.status === "in_progress");
  /**
   * เลยกำหนด/ใกล้กำหนด ใช้ `dueState` ตัวเดียวกับบอร์ดและหน้างาน — งานที่ยังรอมัดจำ
   * ไม่นับทั้งสองอย่าง เพราะกำหนดส่งจะเริ่มนับใหม่ตอนมัดจำเข้า (ครีเอเตอร์ยังเริ่มไม่ได้)
   */
  const dueOf = (o: (typeof active)[number]) => dueState({ ...o, status: o.status as OrderStatus });
  const dueSoon = active.filter((o) => {
    const kind = dueOf(o).kind;
    return (kind === "running" || kind === "overdue") && o.dueAt !== null && daysUntil(o.dueAt) <= 3;
  });

  /**
   * รายได้นับจาก "เงินที่ยืนยันแล้วว่าเข้าจริง" ไม่ใช่ยอดรวมของออเดอร์
   * ออเดอร์ที่ยังไม่จ่ายไม่ใช่รายได้ และตัวเลขที่สูงเกินจริงบนแดชบอร์ด
   * ทำให้ครีเอเตอร์วางแผนผิด
   */
  const revenue = receivedByCurrency(allOrders);

  // งานที่ต้องจัดการ: คำขอใหม่ + เลยกำหนด
  const needsAttention = active
    .filter((o) => o.status === "requested" || dueOf(o).kind === "overdue")
    .slice(0, 5);

  const storageUsed = usage.storageBytes;
  const plan = planDisplay(currentPlan(user.plan ?? "free", user.planUntil ?? null, new Date()));
  const freeLimits = PLANS[plan.shown].limits;

  const stats = [
    { label: t.dashboard.newRequests, value: newRequests.length, icon: Inbox, tone: "text-info" },
    { label: t.dashboard.inProgress, value: inProgress.length, icon: TrendingUp, tone: "text-primary" },
    { label: t.dashboard.dueSoon, value: dueSoon.length, icon: Clock, tone: "text-warning" },
  ];

  return (
    <div className="mx-auto w-full max-w-6xl px-4 py-6 lg:py-8">
      {/* หัวหน้าเพจ */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex min-w-0 items-center gap-3 [overflow-wrap:anywhere]">
          <UserAvatar user={user} className="size-11" />
          <div>
            <h1 className="text-xl font-semibold tracking-tight">
              {t.dashboard.greeting} {user.name}
            </h1>
            {user.handle && <p className="text-sm text-muted-foreground">@{user.handle}</p>}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {user.handle ? (
            <CopyLinkButton
              value={shopUrl(user.handle)}
              label={t.dashboard.shopLink}
              size="sm"
            />
          ) : null}
          <Button asChild size="sm" variant="outline">
            <Link href={shopPageHref}>{user.handle ? t.studio.preview : t.auth.finishSetup}</Link>
          </Button>
        </div>
      </div>

      {/*
        เช็กลิสต์ตั้งร้าน — อยู่บนสุดจนกว่าจะตั้งค่าครบและเผยแพร่แล้ว
        ครีเอเตอร์ใหม่เปิดเข้ามาเจอตัวเลข 0 ทั้งแถวโดยไม่รู้ว่าต้องทำอะไรต่อ
        คือจุดที่คนเลิกใช้มากที่สุด
      */}
      {progress && <SetupChecklist progress={progress} locale={locale} />}

      {/* ตัวเลขสรุป */}
      <div className="mt-6 grid grid-cols-2 gap-3 lg:grid-cols-4">
        {stats.map((s) => (
          <div key={s.label} className="glass-panel rounded-xl border p-4">
            <div className="flex items-center justify-between">
              <p className="text-sm text-muted-foreground">{s.label}</p>
              <s.icon className={`size-4 ${s.tone}`} />
            </div>
            <p className="tabular text-2xl font-semibold xl:text-3xl">{s.value}</p>
          </div>
        ))}

        <div className="glass-panel min-w-0 rounded-xl border p-4">
          <div className="flex items-center justify-between"><p className="text-sm text-muted-foreground">{t.redesign.allTimeRevenue}</p><Wallet className="size-4 text-primary" /></div>
          <p className={cn("tabular font-semibold [overflow-wrap:anywhere]", revenue.length > 1 ? "text-base" : "text-2xl xl:text-3xl")}>
            {revenue.length ? revenue.map(([currency, cents]) =>
              <span key={currency} className="block">{receiptLabel(cents, currency, locale)}</span>) : "0"}
          </p>
          <p className="text-xs text-muted-foreground">{t.redesign.revenueHint}</p>
        </div>
      </div>

      {/*
        ⚠️ `grid-cols-1` (= minmax(0, 1fr)) ต้องมี — ไม่ใส่ คอลัมน์บนมือถือเป็น `auto` ที่กว้างตาม
        แถวป้ายที่ไม่ตัดบรรทัดข้างใน ภาษาอังกฤษ ("Client reviewing" + "Overdue") ดันทั้งหน้าเลื่อนแนวนอนที่ 390px
      */}
      <div className="mt-6 grid grid-cols-1 gap-6 lg:grid-cols-[1.5fr_1fr] lg:items-start">
        {/* ต้องจัดการ */}
        <section>
          <div className="flex items-center justify-between">
            <h2 className="font-semibold">{t.dashboard.needsAttention}</h2>
            <Button asChild variant="ghost" size="sm">
              <Link href="/orders">
                {t.common.viewAll}
                <ArrowRight className="size-3.5" />
              </Link>
            </Button>
          </div>

          {needsAttention.length === 0 ? (
            <Card className="mt-3 items-center gap-3 border-dashed p-10 text-center text-sm text-muted-foreground">
              <CheckCircle2 className="size-8 text-success" />
              {t.dashboard.needsAttentionEmpty}
            </Card>
          ) : (
            <ul className="mt-3 space-y-2">
              {needsAttention.map((o) => {
                const overdue = dueOf(o).kind === "overdue";
                return (
                  <li key={o.code}>
                    <Link href={orderHref(o.code)}>
                      <Card className="flex-row items-center gap-3 p-3 transition-colors hover:bg-accent/40">
                        <div className="min-w-0 flex-1">
                          {/* ตัดบรรทัดได้ — การ์ดเป็น overflow-hidden ถ้าไม่ตัด ป้าย "เลยกำหนด" จะถูกบังบนจอแคบ */}
                          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                            <span className="tabular font-mono text-xs text-muted-foreground">
                              #{o.code}
                            </span>
                            <OrderStatusPill status={o.status as OrderStatus} />
                            {overdue && (
                              <span className="inline-flex items-center gap-1 text-xs text-destructive">
                                <AlertTriangle className="size-3" />
                                {t.order.overdue}
                              </span>
                            )}
                          </div>
                          <p className="mt-0.5 truncate text-sm font-medium">{o.items[0]?.label ?? o.service?.title ?? "—"}</p>
                          <p className="truncate text-xs text-muted-foreground">
                            {o.client?.name ?? "—"} · {formatRelative(o.createdAt, locale)}
                          </p>
                        </div>
                        <div className="shrink-0 text-right">
                          <p className="tabular text-sm font-medium">
                            {o.totalCents > 0
                              ? formatMoney(o.totalCents, o.currency, locale)
                              : t.order.noQuoteYet}
                          </p>
                        </div>
                      </Card>
                    </Link>
                  </li>
                );
              })}
            </ul>
          )}

          <div className="mt-8">
            <h2 className="font-semibold">{t.redesign.quickActions}</h2>
            <div className="mt-3 flex flex-wrap gap-2">
              {[
                { href: "/portfolio" as const, icon: Images, title: t.studio.addWork },
                { href: "/services" as const, icon: LayoutList, title: t.nav.services },
                { href: "/invites" as const, icon: Send, title: t.nav.invites },
              ].map((action) => (
                <Button key={action.href} asChild variant="outline"><Link href={action.href}><action.icon aria-hidden className="size-4" />{action.title}</Link></Button>
              ))}
            </div>
          </div>
        </section>

        {/* ขวา: โควตา + ความเคลื่อนไหว */}
        <aside className="space-y-6">
          <Disclosure className="glass-panel rounded-lg border px-4" title={fill(t.dashboard.quotaTitle, { plan: t.plan[plan.shown] })}
            open={usage.usedSlots > freeLimits.active_orders || usage.services > freeLimits.services || storageUsed > freeLimits.storage_bytes || undefined}>
            {/* ชื่อแพ็กเกจตามที่ใช้จริง — ช่วงเบต้าลิมิตข้างล่างเป็นของ Pro ถ้าหัวข้อยังเขียนว่า Free จะขัดกันเอง */}
            <div className="space-y-4">

            <div>
              <Quota
                label={t.dashboard.quotaOrders}
                used={usage.usedSlots}
                max={freeLimits.active_orders}
                display={`${usage.usedSlots} / ${formatLimit(freeLimits.active_orders, t.compare.values.unlimited)}`}
                overLabel={t.dashboard.overQuota}
              />
              {usage.reservedSlots > 0 && <p className="mt-1 text-xs text-muted-foreground">
                {fill(t.dashboard.quotaReserved, { n: usage.reservedSlots })}
              </p>}
            </div>
            <Quota
              label={t.dashboard.quotaServices}
              used={usage.services}
              max={freeLimits.services}
              display={`${usage.services} / ${formatLimit(freeLimits.services, t.compare.values.unlimited)}`}
              overLabel={t.dashboard.overQuota}
            />
            <Quota
              label={t.dashboard.quotaStorage}
              used={storageUsed}
              max={freeLimits.storage_bytes}
              display={`${formatBytes(storageUsed)} / ${formatBytes(freeLimits.storage_bytes)}`}
              overLabel={t.dashboard.overQuota}
            />

            {/* ไม่ชวนอัปเกรดคนที่ได้ Pro อยู่แล้ว (ช่วงเบต้าคือทุกคน) — ดู planDisplay */}
            {plan.offerUpgrade ? (
              <Button asChild size="sm" variant="outline" className="mt-1 w-full">
                <Link href="/pricing">{t.common.upgrade}</Link>
              </Button>
            ) : null}
            </div>
          </Disclosure>

          {/*
            เดิมเป็นรายการแจ้งเตือนจำลอง — ตาราง notification ยังไม่มี (Phase 1c)
            ระหว่างนี้แสดงออเดอร์ล่าสุดจริง ซึ่งเป็นความเคลื่อนไหวที่มีอยู่แล้ว
            ดีกว่าโชว์การแจ้งเตือนของคนอื่นที่ไม่เคยเกิดขึ้น
          */}
          <Card className="gap-3 p-5">
            <p className="font-medium">{t.dashboard.recentActivity}</p>
            {allOrders.length === 0 ? (
              <p className="py-4 text-center text-sm text-muted-foreground">
                {t.order.emptyAll}
              </p>
            ) : (
              <ul className="space-y-3">
                {allOrders.slice(0, 5).map((o) => (
                  <li key={o.id}>
                    <Link href={orderHref(o.code)} className="group flex gap-2.5">
                      <span className="mt-1.5 size-1.5 shrink-0 rounded-full bg-primary" />
                      <span className="min-w-0">
                        <span className="block truncate text-sm group-hover:underline">
                          {o.items[0]?.label ?? o.service?.title ?? o.code}
                        </span>
                        <span className="block truncate text-xs text-muted-foreground">
                          {o.client?.name ?? "—"} · {t.orderStatus[o.status as OrderStatus]}
                        </span>
                        <span className="block text-xs text-muted-foreground">
                          {formatRelative(o.createdAt, locale)}
                        </span>
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </aside>
      </div>
    </div>
  );
}

function Quota({
  label,
  used,
  max,
  display,
  overLabel,
}: {
  label: string;
  used: number;
  max: number;
  display: string;
  overLabel: string;
}) {
  // ไม่จำกัด = ไม่มีอะไรให้วัดเป็นเปอร์เซ็นต์ แถบจึงว่างไว้แทนที่จะโชว์ 0% เหมือนยังไม่ได้ใช้
  const percent = isUnlimited(max) ? 0 : Math.min(100, Math.round((used / max) * 100));

  /**
   * เกินโควตาได้จริงและเป็นสถานะที่ตั้งใจรองรับ — เช่นคนที่ลด Pro → Free
   * แล้วยังมีงานค้างเกินลิมิต (docs/03-plans-and-entitlements.md §5)
   * ต้องแสดงให้รู้ว่า "เกิน" ไม่ใช่ปล่อยให้แถบเต็มสีปกติจนดูเหมือนระบบพัง
   */
  const over = Number.isFinite(max) && used > max;

  return (
    <div>
      <div className="flex items-baseline justify-between gap-2 text-sm">
        <span className="text-muted-foreground">{label}</span>
        <span className={cn("tabular shrink-0", over && "font-medium text-destructive")}>
          {display}
        </span>
      </div>
      <Progress
        value={percent}
        aria-label={label}
        aria-valuetext={display}
        aria-hidden={isUnlimited(max)}
        className={cn("mt-1.5 h-1.5", over && "*:bg-destructive")}
      />
      {over ? <p className="mt-1 text-xs text-destructive">{overLabel}</p> : null}
    </div>
  );
}
