import "server-only";
import { cache } from "react";
import { requireCreator } from "@/lib/auth-guard";
import { ownerCapabilityAccess } from "@/lib/capabilities/server";
import { getDb } from "@/lib/db";
import { bangkokDay, reportRange, type ReportParams } from "./range";
import type { ActivityReport } from "./report";
import { activityReportSql } from "./sql";

// Request-local, read-only: the sidebar and page can share the same decision during a render.
export const ownAnalyticsScope = cache(async () => {
  const { user } = await requireCreator();
  const access = await ownerCapabilityAccess(user.id, ["analytics", "csv_export"]);
  if (!access || access.scope.isDemo) return null;
  const canReport = access.decisions.get("analytics")?.allowed === true;
  const canExport = access.decisions.get("csv_export")?.allowed === true;
  return canReport || canExport ? { creatorPageId: access.scope.creatorPageId, canReport, canExport } : null;
});

export async function ownActivityReport(params: ReportParams) {
  const scope = await ownAnalyticsScope();
  if (!scope) return null;
  const today = bangkokDay(new Date());
  const range = reportRange(params, today);
  const report = range && scope.canReport
    ? (await getDb().execute<ActivityReport>(activityReportSql(scope.creatorPageId, range))).rows[0] : null;
  return { today, range, report, canReport: scope.canReport, canExport: scope.canExport };
}
