import assert from "node:assert/strict";
import { test } from "node:test";
import { drizzle } from "drizzle-orm/pglite";
import { PGlite } from "@electric-sql/pglite";
import { sql } from "drizzle-orm";
import { DEFAULT_SHOP_THEME, SHOP_ACCENTS, SHOP_PRESETS, type ShopTheme } from "./theme";
import { readShopTheme, ThemeChange } from "./theme-schema";
import { saveShopThemeSql, themeRevision } from "./theme-sql";

const revision = "0".repeat(32);
test("all curated combinations round-trip; old data displays standard, unknown inputs cannot be published", () => {
  for (const preset of SHOP_PRESETS) for (const accent of SHOP_ACCENTS) {
    const theme = { version: 1, preset, accent };
    assert.deepEqual(ThemeChange.parse({ theme, revision }).theme, theme);
    assert.deepEqual(readShopTheme(theme), theme);
  }
  for (const theme of [null, {}, { background: "#fff" }, { ...DEFAULT_SHOP_THEME, version: 2 },
    { ...DEFAULT_SHOP_THEME, preset: "unknown" }, { ...DEFAULT_SHOP_THEME, accent: "#000000" }, { ...DEFAULT_SHOP_THEME, hideBadge: true }]) {
    assert.deepEqual(readShopTheme(theme), DEFAULT_SHOP_THEME);
    assert.equal(ThemeChange.safeParse({ theme, revision }).success, false);
  }
  assert.equal(ThemeChange.safeParse({ theme: DEFAULT_SHOP_THEME, revision, shopId: "other" }).success, false);
});

test("theme writes replace legacy JSON, compare only theme revisions, enforce ownership and reset just that shop", async t => {
  const pg = new PGlite();
  t.after(() => pg.close());
  const db = drizzle(pg);
  await pg.exec(`create table creator_page (id text primary key, user_id text, theme jsonb, is_demo boolean default false, suspended_at timestamptz, updated_at timestamptz);
    insert into creator_page(id,user_id,theme) values ('pa','a','{"legacy":"x"}'),('pb','b','{}');`);
  const state = async (id: string) => (await db.execute<{ theme: unknown; revision: string }>(sql`select theme, ${themeRevision(sql`theme`)} as revision from creator_page where id=${id}`)).rows[0];
  const write = async (userId: string, creatorPageId: string, theme: ShopTheme, rev: string) =>
    (await db.execute<{ revision: string }>(saveShopThemeSql({ userId, creatorPageId }, theme, rev))).rows;
  const a = await state("pa"), b = await state("pb");
  const linen: ShopTheme = { version: 1, preset: "linen", accent: "teal" };
  assert.deepEqual(await write("b", "pa", linen, a.revision), []);
  const [saved] = await write("a", "pa", linen, a.revision);
  assert.deepEqual(await state("pa"), { theme: linen, revision: saved.revision });
  assert.deepEqual(await write("a", "pa", DEFAULT_SHOP_THEME, a.revision), []);
  await pg.exec("update creator_page set is_demo=true where id='pa'");
  assert.deepEqual(await write("a", "pa", DEFAULT_SHOP_THEME, saved.revision), []);
  await pg.exec("update creator_page set is_demo=false, suspended_at=now() where id='pa'");
  assert.deepEqual(await write("a", "pa", DEFAULT_SHOP_THEME, saved.revision), []);
  await pg.exec("update creator_page set suspended_at=null, updated_at=now() where id='pa'");
  await write("a", "pa", DEFAULT_SHOP_THEME, saved.revision);
  assert.deepEqual(await state("pa"), { theme: {}, revision: b.revision });
  assert.deepEqual(await state("pb"), b);
});
