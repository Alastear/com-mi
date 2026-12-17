import Link from "next/link";
import { desc } from "drizzle-orm";
import { Activity, ArrowLeft, RefreshCw } from "lucide-react";
import { requireAdmin } from "@/lib/auth-guard";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { getDb, schema } from "@/lib/db";
import { fill, getDictionary } from "@/lib/i18n/dictionaries";
import { getLocale } from "@/lib/i18n/server";
import { intlLocale } from "@/lib/format";
import { waitlistReady } from "@/lib/waitlist/server";
import { BACKLOG_SECONDS, DELIVERY_ID, outboxMode } from "@/lib/notifications/outbox/policy";
import { outboxReady } from "@/lib/notifications/outbox/server";
import { deadLettersSql, healthSql, PAGE_SIZE, type DeadLetter, type Health } from "@/lib/notifications/outbox/sql";
import { RetryEmail } from "./retry";

export default async function NotificationQueue({ searchParams }: PageProps<"/admin/notifications">) {
  await requireAdmin();
  const locale = await getLocale();
  const { outbox: t, discord, push, waitlist, settings } = getDictionary(locale);
  const channelNames = { email: settings.notifyEmail, discord: discord.title, web_push: push.title };
  const review = { email: t.blocked, discord: discord.review, web_push: push.review };
  const mode = outboxMode();
  const header = <div className="space-y-4">
    <Link href="/admin" className="inline-flex items-center gap-2 text-sm text-muted-foreground hover:underline">
      <ArrowLeft className="size-4" />{t.back}
    </Link>
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h1 className="text-xl font-semibold tracking-tight">{t.adminTitle}</h1>
      <form method="get" action="/admin/notifications">
        <Button type="submit" variant="outline"><RefreshCw />{t.refresh}</Button>
      </form>
    </div>
    <p className="text-sm text-muted-foreground">{t.summary}{" "}
      <Link href="/admin/rollouts?capability=notification_outbox" className="underline">{t.name}</Link>
      {" · "}<Link href="/admin/rollouts?capability=discord" className="underline">{discord.title}</Link>
      {" · "}<Link href="/admin/rollouts?capability=web_push" className="underline">{push.title}</Link>
      {" · "}<Link href="/admin/rollouts?capability=waitlist" className="underline">{waitlist.title}</Link>
    </p>
  </div>;
  const layout = "mx-auto w-full max-w-4xl space-y-6 px-4 py-6 lg:py-8";
  if (!mode || !await outboxReady()) return <div className={layout}>{header}<Card className="p-5">{t.setup}</Card></div>;

  const [{ before }, withWaitlist] = await Promise.all([searchParams, waitlistReady()]);
  const cursor = typeof before === "string" && DELIVERY_ID.test(before) ? before : undefined;
  const db = getDb();
  const [{ rows: [health] }, { rows }, history] = await Promise.all([
    db.execute<Health>(healthSql(mode)),
    db.execute<DeadLetter>(deadLettersSql(mode, cursor, withWaitlist)),
    db.select().from(schema.notificationRetryAudit).orderBy(desc(schema.notificationRetryAudit.id)).limit(10),
  ]);
  const date = new Intl.DateTimeFormat(intlLocale(locale), { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Bangkok" });
  const display = (value: string | Date | null) => value ? date.format(new Date(value)) : t.never;
  const stats = [[t.waiting, health.waiting], [t.sending, health.sending], [t.retries, health.retries], [t.dead, health.dead]] as const;
  const oldest = health.waiting + health.sending + health.retries
    ? fill(t.minutes, { n: Math.ceil(health.oldest_seconds / 60) }) : t.noBacklog;
  const warnings = [health.stale && t.stale, health.oldest_seconds > BACKLOG_SECONDS && t.overdue].filter(Boolean);
  return <div className={layout}>
    {header}
    {mode === "sandbox" && <p className="rounded-lg bg-muted p-3 text-sm">{t.queueSandbox}</p>}
    <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
      {stats.map(([name, count]) => <div key={name} className="glass-panel rounded-xl border p-4">
        <dt className="text-sm text-muted-foreground">{name}</dt>
        <dd className="mt-1 text-2xl font-semibold tabular-nums">{count}</dd>
      </div>)}
    </dl>
    <Card className="gap-3 p-4 text-sm sm:p-5">
      <p className="flex flex-wrap items-center gap-2 font-medium"><Activity className="size-4" />{t.oldest}: {oldest}</p>
      <dl className="space-y-1.5">
        {([[t.started, health.started_at], [t.succeeded, health.succeeded_at], [t.failedRun, health.failed_at]] as const)
          .map(([key, value]) => <div className="flex flex-wrap justify-between gap-x-4" key={key}>
            <dt className="text-muted-foreground">{key}</dt><dd>{display(value)}</dd>
          </div>)}
      </dl>
      {warnings.length > 0 && <p role="status" className="rounded-lg border border-destructive/40 p-3">{warnings.join(" ")}</p>}
    </Card>
    <section className="space-y-3">
      <h2 className="font-semibold">{t.deadTitle}</h2>
      <p className="text-sm text-muted-foreground">{t.retryHint}</p>
      {!rows.length ? <p className="rounded-xl border p-5 text-sm">{t.empty}</p> :
        <ul className="glass-panel divide-y rounded-xl border">
          {rows.slice(0, PAGE_SIZE).map(row => <li key={row.id} className="flex flex-wrap items-center justify-between gap-3 p-4 text-sm">
            <div className="min-w-0 space-y-1 [overflow-wrap:anywhere]">
              <p className="font-medium">{channelNames[row.channel]} · {row.last_error_code} · {fill(t.attempts, { n: row.attempts })}</p>
              <p className="text-xs text-muted-foreground">{row.id} · {display(row.created_at)}</p>
              {row.uncertain && <p>{t.uncertain}</p>}
            </div>
            {row.retryable ? <RetryEmail id={row.id} generation={row.requeues} /> :
              <p className="text-xs text-muted-foreground">{review[row.channel]}</p>}
          </li>)}
        </ul>}
      {rows.length > PAGE_SIZE && <Link className="underline" href={`/admin/notifications?before=${rows[PAGE_SIZE - 1].id}`}>{t.next}</Link>}
    </section>
    <section className="space-y-3">
      <h2 className="font-semibold">{t.history}</h2>
      {history.length ? <ul className="divide-y rounded-xl border text-sm">{history.map(entry =>
        <li key={entry.id} className="space-y-1 p-4 [overflow-wrap:anywhere]">
          <p>{entry.deliveryId} · {entry.errorCode}</p>
          <p className="text-muted-foreground">{t.actor}: {entry.actorUserId ?? "—"} · {display(entry.createdAt)}</p>
        </li>)}</ul> : <p className="text-sm text-muted-foreground">{t.noHistory}</p>}
    </section>
  </div>;
}
