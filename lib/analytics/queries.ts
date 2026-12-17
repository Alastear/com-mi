import "server-only";
import { workspaceScope } from "@/lib/capabilities/workspace";
import { getDb } from "@/lib/db";
import { bangkokDay, reportRange, type ReportParams } from "./range";
import type { ActivityReport } from "./report";
import { activityReportSql } from "./sql";

export async function ownActivityReport(params: ReportParams) {
  const scope = await workspaceScope();
  if (!scope?.canReport && !scope?.canExport) return null;
  const today = bangkokDay(new Date());
  const range = reportRange(params, today);
  const report = range && scope.canReport
    ? (await getDb().execute<ActivityReport>(activityReportSql(scope.creatorPageId, range))).rows[0] : null;
  return { today, range, report, canReport: scope.canReport, canExport: scope.canExport };
}
