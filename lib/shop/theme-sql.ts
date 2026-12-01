import { sql, type SQLWrapper } from "drizzle-orm";
import { DEFAULT_SHOP_THEME, sameShopTheme, type ShopTheme } from "./theme";

// Opaque comparison token for this JSON column only; unrelated shop edits don't conflict.
export const themeRevision = (column: SQLWrapper) => sql<string>`md5(${column}::text)`;

export function saveShopThemeSql(scope: { userId: string; creatorPageId: string }, theme: ShopTheme, revision: string) {
  const value = sameShopTheme(theme, DEFAULT_SHOP_THEME) ? {} : theme;
  const current = themeRevision(sql`theme`);
  return sql`update creator_page set theme = ${JSON.stringify(value)}::jsonb, updated_at = now()
    where id = ${scope.creatorPageId} and user_id = ${scope.userId} and not is_demo and suspended_at is null
      and ${current} = ${revision}
    returning ${current} as revision`;
}
