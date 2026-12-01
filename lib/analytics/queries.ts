import "server-only";
import { cache } from "react";
import { requireCreator } from "@/lib/auth-guard";
import { CapabilityAccessError } from "@/lib/capabilities/authorize";
import { requireCapability } from "@/lib/capabilities/server";
import { getDb } from "@/lib/db";
import { bangkokDay, reportRange, type ReportParams } from "./range";
import type { ActivityReport } from "./report";
import { activityReportSql } from "./sql";

// Request-local, read-only: the sidebar and page can share the same decision during a render.
export const ownAnalyticsScope = cache(async () => {
  await requireCreator();
  try {
    // A generated report always requires full access, never the historical-read exception.
    const scope = await requireCapability("analytics");
    return scope.isDemo ? null : scope;
  } catch (error) {
    if (error instanceof CapabilityAccessError) return null;
    throw error;
  }
});

export async function ownActivityReport(params: ReportParams) {
  const scope = await ownAnalyticsScope();
  if (!scope) return null;
  const today = bangkokDay(new Date());
  const range = reportRange(params, today);
  if (!range) return { today, range: null, report: null } as const;
  const { rows } = await getDb().execute<ActivityReport>(activityReportSql(scope.creatorPageId, range));
  return { today, range, report: rows[0] };
}
