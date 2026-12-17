import Link from "next/link";
import { and, desc, eq } from "drizzle-orm";
import { requireAdmin } from "@/lib/auth-guard";
import { auctionsReady } from "@/lib/auctions/store";
import { getDb, schema } from "@/lib/db";
import { getLocale } from "@/lib/i18n/server";
import { getDictionary } from "@/lib/i18n/dictionaries";
import { RolloutControls } from "./controls";
import { PILOT_CAPABILITIES } from "@/lib/capabilities/rollout-policy";
import { dynamicHref } from "@/lib/routes";

export default async function RolloutsPage({ searchParams }: PageProps<"/admin/rollouts">) {
  await requireAdmin();
  const locale = await getLocale();
  const th = locale === "th";
  const db = getDb();
  const { shop: search, capability: selected } = await searchParams;
  const capability = PILOT_CAPABILITIES.find(c => c === selected) ?? "crm";
  const t = getDictionary(locale);
  const names = { crm: "CRM", analytics: th ? "สถิติงาน" : "Order analytics", csv_export: th ? "ส่งออก CSV" : "CSV export",
    themes: t.settings.themeTitle, hide_badge: t.compare.rows.badge, custom_brief: t.forms.title,
    reference_uploads: t.references.title, notification_outbox: t.outbox.name, discord: t.discord.title, web_push: t.push.title,
    waitlist: t.waitlist.title, listings: t.sale.heading, auctions: t.auction.title, milestones: t.mil.title };
  const reports = capability === "auctions" && await auctionsReady() ? await db.select({
    id: schema.auctionReport.id, reason: schema.auctionReport.reason, round: schema.auctionReport.auctionId,
    shop: schema.listing.creatorPageId, at: schema.auctionReport.createdAt,
  }).from(schema.auctionReport).innerJoin(schema.auction, eq(schema.auctionReport.auctionId, schema.auction.id))
    .innerJoin(schema.listing, eq(schema.auction.listingId, schema.listing.id))
    .orderBy(desc(schema.auctionReport.createdAt)).limit(30) : [];
  const shopFilter = typeof search === "string" ? search.trim().slice(0, 150) : "";
  const [release] = await db.select().from(schema.capabilityRollout).where(eq(schema.capabilityRollout.capability, capability)).limit(1);
  const members = await db.select({ shopId: schema.capabilityCohort.creatorPageId, cohort: schema.capabilityCohort.cohort, version: schema.capabilityCohort.version })
    .from(schema.capabilityCohort).where(and(eq(schema.capabilityCohort.capability, capability), shopFilter ? eq(schema.capabilityCohort.creatorPageId, shopFilter) : undefined)).orderBy(desc(schema.capabilityCohort.updatedAt)).limit(50);
  const audit = await db.select({ id: schema.capabilityAudit.id, actor: schema.capabilityAudit.actorUserId, target: schema.capabilityAudit.target, reason: schema.capabilityAudit.reason, after: schema.capabilityAudit.after, createdAt: schema.capabilityAudit.createdAt })
    .from(schema.capabilityAudit).where(eq(schema.capabilityAudit.capability, capability)).orderBy(desc(schema.capabilityAudit.createdAt)).limit(30);
  return <div key={capability} className="mx-auto max-w-4xl space-y-6 px-4 py-8"><Link href="/admin" className="underline">{th ? "กลับหน้าผู้ดูแล" : "Back to admin"}</Link>
    <nav aria-label={th ? "เลือกฟีเจอร์" : "Select feature"} className="flex flex-wrap gap-2">{PILOT_CAPABILITIES.map(id =>
      <Link key={id} href={dynamicHref(`/admin/rollouts?capability=${id}`)} aria-current={id === capability ? "page" : undefined} className="rounded-md border px-3 py-2 aria-[current=page]:bg-accent">{names[id]}</Link>)}</nav>
    <h1 className="text-xl font-semibold">{th ? `กลุ่มทดลอง: ${names[capability]}` : `${names[capability]} rollout`}</h1>
    {capability === "listings" && <p className="text-sm">{t.sale.pilot}</p>}
    {capability === "auctions" && <p className="text-sm">{t.auction.pilot}</p>}
    {capability === "milestones" && <p className="text-sm">{t.mil.pilot}</p>}
    {reports.length > 0 && <section className="space-y-2">
      <h2 className="font-semibold">{t.auction.reports}</h2>
      <ul className="divide-y rounded-xl border">{reports.map(row => <li key={row.id} className="space-y-1 p-3 text-sm wrap-anywhere">
        <p>{row.shop} · {row.round}</p><p className="whitespace-pre-wrap">{row.reason}</p>
        <time className="text-muted-foreground">{row.at.toLocaleString(th ? "th-TH" : "en-US", { timeZone: "Asia/Bangkok" })}</time>
      </li>)}</ul>
    </section>}
    {capability === "notification_outbox" && <p className="text-sm">{t.outbox.pilotHint}{" "}
      <Link className="underline" href="/admin/notifications">{t.outbox.adminTitle}</Link></p>}
    {(capability === "discord" || capability === "web_push" || capability === "waitlist") && <p className="text-sm">
      {capability === "discord" ? t.discord.pilotHint : capability === "waitlist" ? t.waitlist.pilotHint : t.push.pilotHint}{" "}
      <Link className="underline" href="/admin/rollouts?capability=notification_outbox">{t.outbox.name}</Link></p>}
    <p className="text-sm text-muted-foreground">{th ? "internal ใช้เฉพาะ staging/development ส่วน beta ต้องเปิดให้ร้านนั้นด้วย การพักมีผลเฉพาะฟีเจอร์ที่เลือก" : "Internal access is for staging/development. Beta also requires shop membership. Pausing affects only the selected feature."}</p>
    <p>{th ? "สถานะปัจจุบัน" : "Current status"}: {release?.status ?? "planned"}</p>
    <RolloutControls key={`release-${release?.version ?? 0}`} capability={capability} kind="release" current={release?.status} version={release?.version ?? 0} />
    <RolloutControls capability={capability} kind="cohort" version={0} />
    <h2 className="font-semibold">{th ? "สมาชิกที่แก้ไขล่าสุด (สูงสุด 50 ร้าน)" : "Recently updated members (up to 50)"}</h2>
    <form className="flex flex-wrap items-end gap-2"><input type="hidden" name="capability" value={capability} /><label className="flex-1 text-sm">{th ? "ค้นหาสมาชิกด้วยรหัสร้าน" : "Find member by shop ID"}<input name="shop" defaultValue={shopFilter} maxLength={150} className="mt-1 block min-h-11 w-full rounded-lg border bg-background px-3" /></label><button className="min-h-11 rounded-lg border px-4">{th ? "ค้นหา" : "Search"}</button></form>
    {members.map(member => <RolloutControls key={`${member.shopId}-${member.version}`} capability={capability} kind="cohort" shopId={member.shopId} current={member.cohort} version={member.version} />)}
    <h2 className="font-semibold">{th ? "ประวัติล่าสุด 30 รายการ" : "Latest 30 audit records"}</h2>
    <ul className="divide-y rounded-xl border">{audit.map(row => <li key={row.id} className="space-y-1 p-3 text-sm [overflow-wrap:anywhere]"><p>{row.target} → {String(row.after.status ?? row.after.cohort ?? "")}</p><p>{row.reason}</p><p className="text-xs text-muted-foreground">{th ? "ผู้แก้ไข" : "Actor"}: {row.actor ?? "—"}</p><time className="text-muted-foreground">{row.createdAt.toLocaleString(th ? "th-TH" : "en-US", { timeZone: "Asia/Bangkok" })}</time></li>)}</ul>
  </div>;
}
