import { activityCsv, type ExportEntry } from "@/lib/analytics/csv";
import { bangkokDay, exportFilename, exportRange } from "@/lib/analytics/range";
import { activityExportSql, CSV_ROW_LIMIT } from "@/lib/analytics/sql";
import { getSession } from "@/lib/auth-guard";
import { ownerCapabilityAccess } from "@/lib/capabilities/server";
import { getDb } from "@/lib/db";
import { intlLocale } from "@/lib/format";
import { fill, getDictionary } from "@/lib/i18n/dictionaries";
import { getLocale } from "@/lib/i18n/server";

const privateHeaders = { "Cache-Control": "private, no-store" };
const error = (message: string, status: number) => new Response(message, { status, headers: privateHeaders });

export async function GET(request: Request) {
  const [session, locale] = await Promise.all([getSession(), getLocale()]);
  const t = getDictionary(locale).analytics;
  if (!session) return error(t.csv.signedOut, 401);
  // A new file needs a fresh export decision; neither an open report nor historical-read access suffices.
  const access = await ownerCapabilityAccess(session.user.id, ["csv_export"]);
  if (!access || access.scope.isDemo || !access.decisions.get("csv_export")?.allowed) return error(t.csv.denied, 403);

  const range = exportRange(new URL(request.url).searchParams, bangkokDay(new Date()));
  if (!range) return error(t.invalid, 400);
  const { rows } = await getDb().execute<ExportEntry>(activityExportSql(access.scope.creatorPageId, range));
  if (rows.length > CSV_ROW_LIMIT) return error(fill(t.csv.tooLarge, { limit: CSV_ROW_LIMIT.toLocaleString(intlLocale(locale)) }), 422);
  return new Response(activityCsv(rows, locale), { headers: {
    ...privateHeaders,
    "Content-Type": "text/csv; charset=utf-8",
    "Content-Disposition": `attachment; filename="${exportFilename(range)}"`,
  } });
}
