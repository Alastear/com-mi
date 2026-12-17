import { sql, type SQL } from "drizzle-orm";
import { isUndeliverableAddress } from "@/lib/email/address";
import { isOrderCode } from "@/lib/orders/code";
import type { Mail } from "./provider";
import type { Mode, Outcome } from "./policy";
import { claimDeliverySql, dispatchSql, settleSql, type Dispatch, type Lease } from "./sql";
import { completeSql, deferSql, dispatchDiscordSql, type Dispatch as DiscordDispatch } from "../discord/sql";
import { sendDiscord, type Post } from "../discord/provider";
import type { DiscordConfig } from "../discord/target";
import { completePushSql, dispatchPushSql } from "../push/sql";
import { sendPush, type PushPost } from "../push/provider";
import type { PushConfig, Target } from "../push/target";

type Worker = {
  mode: Mode;
  query: <T extends Record<string, unknown>>(statement: SQL) => Promise<T[]>;
  wait: () => Promise<void>;
  send: (mail: Mail) => Promise<Outcome>;
  discord?: DiscordConfig | null;
  post?: Post;
  push?: PushConfig | null;
  pushPost?: PushPost;
};

async function deliverMail(worker: Worker, job: Lease): Promise<Outcome | null> {
  if (worker.mode === "resend") await worker.wait();
  const [target] = await worker.query<Dispatch>(dispatchSql(worker.mode, job));
  if (!target) return null; // lease expired or changed hands
  if (!target.safe) return { status: "dead", code: "window_closed", uncertain: true };
  if (!target.email || ("code" in target && (!target.code || !isOrderCode(target.code)))) return { status: "suppressed", code: "no_access" };
  if (worker.mode === "sandbox") return { status: "simulated" };
  if (isUndeliverableAddress(target.email)) return { status: "suppressed", code: "invalid_recipient" };
  const mail = { id: job.id, attempt: job.attempts, email: target.email, locale: target.locale };
  return worker.send("code" in target ? { ...mail, code: target.code!, ...(target.listing && { listing: true }) } :
    { ...mail, kind: target.kind, entry: target.entry, expires: target.expires });
}

async function deliver(worker: Worker, job: Lease): Promise<Outcome["status"] | "lostLease"> {
  const { query, mode, discord } = worker;
  let outcome: Outcome | null;
  if (job.channel === "email") {
    outcome = await deliverMail(worker, job);
  } else if (job.uncertain) {
    // Neither push nor Discord can safely replay an unacknowledged POST.
    outcome = { status: "dead", code: "lease_expired", uncertain: true };
  } else if (job.channel === "web_push") {
    const [target] = worker.push ? await query<Target>(dispatchPushSql(mode, job)) : [];
    if (target && worker.push) {
      outcome = await sendPush(worker.push, target, job.id, job.attempts, worker.pushPost);
      return (await query(completePushSql(target, outcome, job))).length ? outcome.status : "lostLease";
    }
    outcome = { status: "suppressed", code: "no_access" };
  } else if (!discord) {
    outcome = { status: "suppressed", code: "no_access" };
  } else {
    const [target] = await query<DiscordDispatch>(dispatchDiscordSql(mode, job));
    if (target?.blocked) return (await query(deferSql(job, target))).length ? "retry" : "lostLease";
    if (target) {
      const result = await sendDiscord(discord, target, target.locale, target.code, job.attempts, worker.post);
      return (await query(completeSql(target, result, job))).length ? result.outcome.status : "lostLease";
    }
    outcome = { status: "suppressed", code: "no_access" };
  }
  return outcome && (await query(settleSql(job, outcome))).length ? outcome.status : "lostLease";
}

/** Targeted wakes never count as scheduler heartbeats and cannot drain somebody else's queue. */
export async function runOutbox(worker: Worker, only?: string) {
  const { query, mode } = worker;
  const report = { sent: 0, simulated: 0, retry: 0, suppressed: 0, dead: 0, lostLease: 0 };
  const deadline = Date.now() + 35_000;
  if (!only) await query(sql`insert into notification_worker(mode,started_at) values(${mode},statement_timestamp())
    on conflict(mode) do update set started_at=excluded.started_at`);
  try {
    for (let i = 0; i < (only ? 1 : 30) && Date.now() < deadline; i++) {
      const [job] = await query<Lease>(claimDeliverySql(mode, only));
      if (!job) break;
      if (!job.lease_token) { report.dead++; continue; }
      report[await deliver(worker, job)]++;
    }
    if (!only) await query(sql`update notification_worker set succeeded_at=statement_timestamp() where mode=${mode}`);
    return report;
  } catch {
    // Failed acknowledgements are not provider rejections. Let the lease expire with its original key.
    if (!only) await query(sql`update notification_worker set failed_at=statement_timestamp() where mode=${mode}`).catch(() => {});
    throw new Error("Notification worker interrupted");
  }
}
