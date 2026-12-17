"use client";

import { useMemo, useOptimistic, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { AlertTriangle, Clock, LayoutGrid, List, MoveRight } from "lucide-react";
import { toast } from "sonner";
import { OrderStatusPill } from "@/components/status-pill";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useLocale } from "@/lib/i18n/client";
import type { Dictionary } from "@/lib/i18n/dictionaries";
import type { Locale } from "@/lib/i18n/config";
import { formatMoney, formatRelative } from "@/lib/format";
import { BOARD_COLUMNS, type BoardColumn, type OrderStatus } from "@/lib/types";
import { cn } from "@/lib/utils";
import { orderHref } from "@/lib/routes";
import { boardDropTarget, boardMenuTargets, columnOf } from "@/lib/orders/board";
import { transitionOrder } from "@/lib/orders/actions";
import type { DueLabel } from "@/lib/orders/labels";

/**
 * ข้อมูลการ์ดที่หน้า /orders แบนมาให้ — ไม่ใช่แถวดิบจาก Drizzle
 * ทุกฟิลด์ต้อง serialize ข้ามไปฝั่ง client ได้ วันที่จึงเป็น ISO string ไม่ใช่ Date
 */
export type BoardOrder = {
  id: string;
  code: string;
  status: OrderStatus;
  staged?: boolean;
  title: string;
  clientName: string;
  clientImage: string | null;
  currency: string;
  totalCents: number;
  amountPaidCents: number;
  dueAt: string | null;
  /**
   * ป้ายกำหนดส่งที่คิดเสร็จแล้วฝั่ง server (`dueLabel`) — null = ไม่ต้องแสดง (ส่งงาน/จบแล้ว)
   *
   * คิดที่ server ไม่ใช่ตอน render ฝั่ง client: ขึ้นกับเวลาปัจจุบัน ถ้าคิดสองฝั่ง
   * HTML จากเซิร์ฟเวอร์กับจากเบราว์เซอร์จะไม่ตรงกันตรงเส้นกำหนดส่งพอดี (เหตุผลเดียวกับ `getLiveQuote`)
   */
  due: DueLabel | null;
  createdAt: string;
  /** `orderVersion(updatedAt)` ตอนวาดบอร์ด — ส่งคู่กับสถานะให้ `transitionOrder` จับการ์ดค้าง */
  version: number;
};

/**
 * บอร์ดคิวงาน
 *
 * ใช้ HTML5 drag-and-drop (ไม่พึ่ง @dnd-kit — bundle เล็กกว่าและพอสำหรับบอร์ดห้าคอลัมน์)
 * พร้อมเมนู "ย้ายไป…" ที่เป็นทางเดียวสำหรับคีย์บอร์ดและมือถือ
 *
 * **เมนูไม่ใช่แค่ทางเลือกสำรอง** — การเปลี่ยนสถานะสามแบบที่ใช้บ่อยที่สุด
 * (รับคำขอ / เริ่มลงมือ / กลับมาแก้) เกิดขึ้นภายในคอลัมน์เดียวกัน จึงลากไม่ได้เลย
 * ถ้ามีแต่การลาก ครีเอเตอร์จะทำงานประจำวันไม่ได้ (ดู lib/orders/board.ts)
 */
export function OrderBoard({ orders }: { orders: BoardOrder[] }) {
  const { t, locale } = useLocale();
  const router = useRouter();
  const [view, setView] = useState<"board" | "list">("board");
  const [dragging, setDragging] = useState<string | null>(null);
  const [overColumn, setOverColumn] = useState<BoardColumn | null>(null);
  const [, startMove] = useTransition();

  /**
   * ขยับการ์ดทันทีที่ปล่อย แล้วค่อยรอเซิร์ฟเวอร์
   *
   * useOptimistic ย้อนสถานะกลับให้เองเมื่อ action จบและข้อมูลจริงมาแทน
   * — ถ้าเซิร์ฟเวอร์ปฏิเสธ การ์ดจะเด้งกลับที่เดิมโดยไม่ต้องเขียนโค้ด rollback เอง
   */
  const [items, moveOptimistic] = useOptimistic(
    orders,
    (prev: BoardOrder[], move: { code: string; to: OrderStatus }) =>
      prev.map((o) => (o.code === move.code ? { ...o, status: move.to } : o)),
  );

  const dragged = items.find((o) => o.code === dragging) ?? null;

  const columns = useMemo(
    () =>
      BOARD_COLUMNS.map((status) => ({
        status,
        items: items.filter((o) => columnOf(o.status) === status),
      })),
    [items],
  );

  function move(code: string, to: OrderStatus) {
    /**
     * สถานะที่การ์ดใบนี้วาดอยู่ — มาจาก `orders` (ข้อมูลจาก server) ไม่ใช่ `items` ที่ถูกขยับล่วงหน้าแล้ว
     * server ปฏิเสธเป็น `stale` ถ้าของจริงเปลี่ยนไปจากที่บอร์ดนี้เห็น ดู `from` ใน transitionOrder
     */
    const seen = orders.find((o) => o.code === code);
    if (!seen) return;
    const { status: from, version } = seen;
    startMove(async () => {
      moveOptimistic({ code, to });
      const res = await transitionOrder({ code, from, version, to });
      if (res.ok) {
        toast.success(`#${code} → ${t.orderStatus[to]}`);
      } else {
        // การ์ดเด้งกลับเองเมื่อ transition จบ — toast แค่บอกว่าทำไมถึงไม่ผ่าน
        toast.error(
          res.error === "stale"
            ? t.order.moveStale
            : res.error === "wrong_actor" || res.error === "not_allowed"
              ? t.order.moveNotAllowed
              : t.error.title,
        );
        // บอร์ดถือ snapshot เก่าอยู่ — ดึงของจริงมาวาดใหม่ ไม่งั้นลากซ้ำก็เจอ error เดิม
        router.refresh();
      }
    });
  }

  return (
    <>
      <div className="flex items-center justify-between gap-3">
        <h1 className="text-xl font-semibold tracking-tight">{t.order.title}</h1>

        <div className="inline-flex rounded-lg border p-0.5">
          {(
            [
              { id: "board", icon: LayoutGrid, label: t.order.boardView },
              { id: "list", icon: List, label: t.order.listView },
            ] as const
          ).map((v) => (
            <button
              key={v.id}
              onClick={() => setView(v.id)}
              aria-pressed={view === v.id}
              className={cn(
                "inline-flex min-h-11 min-w-11 items-center justify-center gap-1.5 rounded-md px-2.5 py-2 text-sm transition-colors",
                view === v.id
                  ? "bg-secondary font-medium"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              <v.icon className="size-3.5" />
              {/* sr-only ไม่ใช่ hidden — ไอคอน lucide เป็น aria-hidden โดยอัตโนมัติ
                  ถ้าซ่อน label ด้วย `hidden` ปุ่มจะไม่มีชื่อเลยบนจอเล็ก */}
              <span className="sr-only sm:not-sr-only">{v.label}</span>
            </button>
          ))}
        </div>
      </div>

      {view === "board" ? (
        <div role="region" aria-label={t.order.boardView} tabIndex={0} className="mt-5 flex gap-3 overflow-x-auto rounded-xl pb-4">
          {columns.map((col) => (
            <div
              key={col.status}
              onDragOver={(e) => {
                // ไม่ preventDefault = เบราว์เซอร์แสดงเคอร์เซอร์ "ห้ามวาง" ให้เอง
                // ไม่ต้องเขียน UI บอกว่าลงไม่ได้ และไม่ต้องรอเซิร์ฟเวอร์ปฏิเสธทีหลัง
                if (!dragged || boardDropTarget(dragged.status, col.status) === null) return;
                e.preventDefault();
                setOverColumn(col.status);
              }}
              onDragLeave={() => setOverColumn((c) => (c === col.status ? null : c))}
              onDrop={(e) => {
                // ต้อง preventDefault ที่ drop ด้วย ไม่ใช่แค่ที่ dragOver
                // ไม่งั้นเบราว์เซอร์จะทำ default action กับ URL ที่อยู่ใน drag data store
                // (การ์ดมี <Link> อยู่ข้างใน → เบราว์เซอร์ใส่ text/uri-list ให้เอง)
                // ผลคือปล่อยการ์ดแล้วเด้งออกจากบอร์ดไปหน้าออเดอร์ทันที
                e.preventDefault();
                const to = dragged ? boardDropTarget(dragged.status, col.status) : null;
                if (dragged && to) move(dragged.code, to);
                setDragging(null);
                setOverColumn(null);
              }}
              className={cn(
                "glass-panel flex w-[268px] shrink-0 flex-col rounded-xl border transition-colors",
                overColumn === col.status && "border-primary bg-primary/5",
              )}
            >
              <div className="flex items-center gap-2 px-3 py-2.5">
                <span className="text-sm font-medium">{t.orderStatus[col.status]}</span>
                <span className="tabular grid size-5 place-items-center rounded-full bg-muted text-xs text-muted-foreground">
                  {col.items.length}
                </span>
              </div>

              <div className="flex flex-1 flex-col gap-2 px-2 pb-2">
                {col.items.length === 0 ? (
                  <p className="px-2 py-8 text-center text-xs text-muted-foreground">
                    {t.order.empty}
                  </p>
                ) : (
                  col.items.map((o) => (
                    <OrderCard
                      key={o.code}
                      order={o}
                      locale={locale}
                      t={t}
                      onDragStart={() => setDragging(o.code)}
                      onDragEnd={() => setDragging(null)}
                      onMove={(to) => move(o.code, to)}
                      dragging={dragging === o.code}
                    />
                  ))
                )}
              </div>
            </div>
          ))}
        </div>
      ) : (
        <Card className="mt-5 gap-0 overflow-hidden p-0">
          <ul className="divide-y">
            {items.map((o) => {
              // ตัวเดียวกับการ์ดและหน้างาน — งานที่ส่งแล้ว/รอมัดจำไม่ขึ้นแดง
              const due = o.due;
              return (
                <li key={o.code}>
                  <Link
                    href={orderHref(o.code)}
                    className="flex items-center gap-3 p-3 transition-colors hover:bg-accent/40"
                  >
                    <span className="tabular hidden font-mono text-xs text-muted-foreground sm:block">
                      #{o.code}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium">{o.title}</span>
                      <span className="block truncate text-xs text-muted-foreground">
                        {o.clientName}
                      </span>
                    </span>
                    <OrderStatusPill status={o.status} className="hidden sm:inline-flex" />
                    <span
                      className={cn(
                        "tabular hidden w-24 text-right text-xs md:block",
                        due?.tone === "overdue" ? "text-destructive" : "text-muted-foreground",
                      )}
                    >
                      {/* ยังไม่ถึงกำหนด = วันที่แบบสัมพัทธ์เหมือนเดิม · เลย/รอมัดจำ = ข้อความของป้าย */}
                      {due?.kind === "running" && o.dueAt
                        ? formatRelative(o.dueAt, locale)
                        : (due?.text ?? "—")}
                    </span>
                    <span className="tabular w-20 shrink-0 text-right text-sm">
                      {o.totalCents > 0
                        ? formatMoney(o.totalCents, o.currency, locale)
                        : t.order.needsQuote}
                    </span>
                  </Link>
                </li>
              );
            })}
          </ul>
        </Card>
      )}
    </>
  );
}

function OrderCard({
  order,
  locale,
  t,
  onDragStart,
  onDragEnd,
  onMove,
  dragging,
}: {
  order: BoardOrder;
  locale: Locale;
  t: Dictionary;
  onDragStart: () => void;
  onDragEnd: () => void;
  onMove: (to: OrderStatus) => void;
  dragging: boolean;
}) {
  /**
   * ป้ายกำหนดส่งมาจาก `dueLabel` ตัวเดียวกับหน้างาน — null = ไม่ต้องนับแล้ว (ส่งงาน/จบแล้ว)
   * เดิมคิด `daysUntil < 0` เอง การ์ดในคอลัมน์ "ส่งแล้ว" จึงขึ้นแดงว่าเลยกำหนดทั้งที่ส่งไปแล้ว
   */
  const due = order.due;
  const urgency = due === null ? null : due.tone === "normal" ? "ok" : due.tone;
  const moveTargets = order.staged ? [] : boardMenuTargets(order.status);

  return (
    <div
      draggable={!order.staged}
      onDragStart={(e) => {
        // ยึดการ์ดทั้งใบเป็น drag source และเขียนทับ payload ที่เบราว์เซอร์
        // จะใส่ URL ของ <Link> ข้างในให้เอง (ต้นเหตุที่ทำให้ปล่อยแล้วเด้งออกจากหน้า)
        e.dataTransfer.effectAllowed = "move";
        e.dataTransfer.setData("text/plain", order.code);
        onDragStart();
      }}
      onDragEnd={onDragEnd}
      className={cn(
        "group relative rounded-lg border bg-card transition-opacity",
        dragging && "opacity-40",
      )}
    >
      {/* แถบสีบอกความเร่งด่วน */}
      {urgency ? (
        <span
          aria-hidden
          className={cn(
            "absolute inset-y-2 left-0 w-0.5 rounded-full",
            urgency === "overdue" && "bg-destructive",
            urgency === "soon" && "bg-warning",
            urgency === "ok" && "bg-success/60",
          )}
        />
      ) : null}

      {/* draggable={false} — anchor ลากได้เองโดยปริยาย ต้องปิดไม่ให้แย่งเป็น drag source */}
      <Link href={orderHref(order.code)} draggable={false} className="block p-3 pl-3.5">
        <div className={cn("flex gap-2.5", moveTargets.length > 0 && "pr-8 pointer-coarse:pr-11")}>
          <div className="min-w-0 flex-1">
            <p className="tabular font-mono text-xs text-muted-foreground">#{order.code}{order.staged && ` · ${t.mil.title}`}</p>
            <p className="truncate text-sm font-medium">{order.title}</p>
            <p className="truncate text-xs text-muted-foreground">{order.clientName}</p>
          </div>
        </div>

        <div className="mt-2.5 flex items-center gap-2 text-xs">
          {order.totalCents > 0 ? (
            <span className="tabular font-medium">
              {formatMoney(order.totalCents, order.currency, locale)}
            </span>
          ) : (
            <span className="text-muted-foreground">
{t.order.needsQuote}
            </span>
          )}

          {due !== null && (
            <span
              className={cn(
                "tabular inline-flex items-center gap-1",
                urgency === "overdue"
                  ? "font-medium text-destructive"
                  : urgency === "soon"
                    ? "text-warning"
                    : "text-muted-foreground",
              )}
            >
              {urgency === "overdue" ? (
                <AlertTriangle className="size-3" />
              ) : (
                <Clock className="size-3" />
              )}
              {due.text}
            </span>
          )}

        </div>

        {/*
          เดิมเป็นแถบ "ความคืบหน้า" ที่ไม่มีคอลัมน์รองรับใน DB เลย
          เปลี่ยนเป็นสัดส่วนเงินที่ได้รับจริง ซึ่งเป็นตัวเลขที่มีอยู่และครีเอเตอร์ต้องรู้
        */}
        {order.totalCents > 0 && order.amountPaidCents > 0 ? (
          <div className="mt-2.5 flex items-center gap-2">
            <div className="h-1 flex-1 overflow-hidden rounded-full bg-muted">
              <div
                className="h-full rounded-full bg-success"
                style={{
                  width: `${Math.min(100, (order.amountPaidCents / order.totalCents) * 100)}%`,
                }}
              />
            </div>
            <span className="tabular text-xs text-muted-foreground">
              {order.amountPaidCents >= order.totalCents
                ? t.order.fullyPaid
                : formatMoney(order.amountPaidCents, order.currency, locale)}
            </span>
          </div>
        ) : null}
      </Link>

      {/* ทางเลือกสำหรับคีย์บอร์ดและมือถือ — HTML5 DnD ใช้ไม่ได้บนสองอย่างนี้ */}
      {moveTargets.length > 0 && <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size="icon"
            className="absolute top-1.5 right-1.5 size-8 bg-card transition-opacity pointer-coarse:size-11 [@media(hover:hover)]:opacity-0 group-hover:opacity-100 focus-visible:opacity-100 data-open:opacity-100"
            aria-label={t.order.moveTo}
          >
            <MoveRight className="size-3.5" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuLabel>{t.order.moveTo}</DropdownMenuLabel>
          {/* เฉพาะปลายทางที่ state machine อนุญาตจริง — เดิมโชว์ทุกคอลัมน์แล้วกดแล้วพัง */}
          {moveTargets.map((to) => (
            <DropdownMenuItem key={to} onClick={() => onMove(to)}>
              {t.orderStatus[to]}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>}
    </div>
  );
}
