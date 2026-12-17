import "server-only";
import { cache } from "react";
import { requireCreator } from "@/lib/auth-guard";
import { ownerCapabilityAccess } from "./server";

// Request-local read projection for the workspace. Writes still authorize at the action.
export const workspaceScope = cache(async () => {
  const { user } = await requireCreator();
  const access = await ownerCapabilityAccess(user.id, ["analytics", "csv_export", "crm", "listings"]);
  if (!access || access.scope.isDemo) return null;
  return {
    creatorPageId: access.scope.creatorPageId,
    canReport: access.decisions.get("analytics")?.allowed === true,
    canExport: access.decisions.get("csv_export")?.allowed === true,
    canUseClients: access.decisions.get("crm")?.allowed === true,
    canList: access.decisions.get("listings")?.allowed === true,
  };
});
