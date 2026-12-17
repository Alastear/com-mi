"use server";
import { revalidatePath } from "next/cache";
import { sql } from "drizzle-orm";
import { requireAdmin } from "@/lib/auth-guard";
import { getDb } from "@/lib/db";
import { newId } from "@/lib/db/id";
import { RolloutInput } from "./rollout-policy";
import { rolloutMutationSql } from "./rollout-sql";
import { briefStorageReadySql } from "@/lib/briefs/sql";
import { referenceStoreReady } from "@/lib/references/server";
import { canEnroll } from "@/lib/notifications/outbox/server";
import { canEnrollDiscord } from "@/lib/notifications/discord/server";
import { canEnrollPush } from "@/lib/notifications/push/server";
import { canEnrollWaitlist } from "@/lib/waitlist/server";
import { listingsReady } from "@/lib/listings/server";
import { canEnrollAuctions } from "@/lib/auctions/store";
import { milestonesReady } from "@/lib/milestones/store";

export async function updateRollout(input: unknown) {
  const session = await requireAdmin();
  const parsed = RolloutInput.safeParse(input);
  if (!parsed.success) return { ok: false, error: "invalid" } as const;
  const v = parsed.data;
  const db = getDb();
  if (v.capability === "milestones" && (v.kind === "release" ? v.status !== "paused" : v.cohort !== "revoked")
    && !await milestonesReady()) return { ok: false, error: "milestone_store" } as const;
  if (v.capability === "auctions" && (v.kind === "release" ? v.status !== "paused" : v.cohort !== "revoked")
    && !await canEnrollAuctions(v.kind === "cohort" ? v.creatorPageId : undefined)) return { ok: false, error: "auction_store" } as const;
  if (v.capability === "listings" && (v.kind === "release" ? v.status !== "paused" : v.cohort !== "revoked")
    && (!process.env.CRON_SECRET?.trim() || !await listingsReady())) return { ok: false, error: "listing_store" } as const;
  if (v.capability === "waitlist" && (v.kind === "release" ? v.status !== "paused" : v.cohort !== "revoked")
    && !await canEnrollWaitlist(v.kind === "cohort" ? v.creatorPageId : undefined)) return { ok: false, error: "waitlist_store" } as const;
  if (v.capability === "web_push" && (v.kind === "release" ? v.status !== "paused" : v.cohort !== "revoked")
    && !await canEnrollPush(v.kind === "cohort" ? v.creatorPageId : undefined)) return { ok: false, error: "push_store" } as const;
  if (v.capability === "discord" && (v.kind === "release" ? v.status !== "paused" : v.cohort !== "revoked")
    && !await canEnrollDiscord(v.kind === "cohort" ? v.creatorPageId : undefined)) return { ok: false, error: "discord_store" } as const;
  if (v.capability === "notification_outbox" && (v.kind === "release" ? v.status !== "paused" : v.cohort !== "revoked")
    && !await canEnroll()) return { ok: false, error: "outbox_store" } as const;
  if (v.capability === "reference_uploads" && (v.kind === "release" ? v.status !== "paused" : v.cohort !== "revoked")
    && !await referenceStoreReady()) return { ok: false, error: "reference_store" } as const;
  if (v.capability === "custom_brief" && (v.kind === "release" ? v.status !== "paused" : v.cohort !== "revoked")) {
    if (!(await db.execute<{ ready: boolean }>(briefStorageReadySql)).rows[0]?.ready) return { ok: false, error: "brief_store" } as const;
  }
  if (v.capability === "hide_badge" && (v.kind === "release" ? v.status !== "paused" : v.cohort !== "revoked")) {
    const ready = await db.execute(sql`select 1 where to_regclass('public.shop_credit_preference') is not null`);
    if (!ready.rows.length) return { ok: false, error: "credit_store" } as const;
  }
  const rows = await db.execute<{ version: number }>(rolloutMutationSql(v, session.user.id, newId("audit")));
  if (!rows.rows.length) return { ok: false, error: "conflict" } as const;
  revalidatePath("/admin/rollouts");
  if (v.capability === "notification_outbox" || v.capability === "waitlist") {
    revalidatePath("/shop");
    revalidatePath("/my/requests");
    revalidatePath("/(public)/[handle]", "layout");
  }
  if (v.capability === "notification_outbox" || v.capability === "discord" || v.capability === "web_push" || v.capability === "waitlist") {
    revalidatePath("/settings");
    revalidatePath("/admin/notifications");
  } else if (v.capability === "listings" || v.capability === "auctions") {
    revalidatePath("/listings");
    revalidatePath("/(public)/[handle]", "layout");
  } else if (v.capability === "milestones") {
    revalidatePath("/orders", "layout");
    revalidatePath("/my/requests", "layout");
  } else if (v.capability === "themes" || v.capability === "hide_badge") {
    revalidatePath("/settings");
    revalidatePath("/(public)/[handle]", v.capability === "themes" ? "layout" : "page");
  } else if (v.capability === "custom_brief") {
    revalidatePath("/(app)/services/[id]", "page");
    revalidatePath("/(public)/[handle]/s/[slug]", "page");
  } else if (v.capability === "reference_uploads") {
    revalidatePath("/(public)/[handle]/s/[slug]", "page");
  } else {
    revalidatePath(v.capability === "crm" ? "/clients" : "/analytics", "layout");
  }
  return { ok: true, version: rows.rows[0].version } as const;
}
