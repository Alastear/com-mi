import { SERVICE_KINDS, type ServiceKind } from "@/lib/types";

export const PAGE_SIZE = 24;
export type DiscoveryFilters = { q: string; kind?: ServiceKind; open: boolean };
type Params = Record<string, string | string[] | undefined>;

export function readDiscovery(params: Params): DiscoveryFilters & { page: number } {
  const n = typeof params.page === "string" && /^\d{1,6}$/.test(params.page) ? Number(params.page) : 1;
  return {
    q: typeof params.q === "string" ? params.q.trim().slice(0, 100) : "",
    kind: SERVICE_KINDS.find((kind) => kind === params.kind),
    open: params.open === "1",
    page: Math.max(1, n),
  };
}

export function exploreHref(filters: Partial<DiscoveryFilters> = {}, page = 1): "/explore" | `/explore?${string}` {
  const sp = new URLSearchParams();
  if (filters.q) sp.set("q", filters.q);
  if (filters.kind) sp.set("kind", filters.kind);
  if (filters.open) sp.set("open", "1");
  if (page > 1) sp.set("page", String(page));
  return sp.size ? `/explore?${sp}` : "/explore";
}
