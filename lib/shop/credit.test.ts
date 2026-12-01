import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { canHideShopCredit, shopCreditWrite } from "./credit";

const grant = { status: "beta", cohort: "beta" };
const shop = { userId: "a", ownerUserId: "a", creatorPageId: "pa", isDemo: false, userSuspended: false, shopSuspended: false,
  inInternalCohort: false, inBetaCohort: false, plan: "pro", planUntil: null, rollouts: { hide_badge: grant } };

test("only a currently entitled badge pilot can hide the public credit, independently of themes", () => {
  assert.equal(canHideShopCredit(shop, "production", false), true);
  for (const change of [
    { rollouts: {} }, { rollouts: { themes: grant } },
    { rollouts: { hide_badge: { status: "beta", cohort: null } } },
    { rollouts: { hide_badge: { status: "beta", cohort: "revoked" } } },
    { rollouts: { hide_badge: { status: "paused", cohort: "beta" } } },
    { plan: "free" }, { planUntil: new Date(0) }, { isDemo: true }, { shopSuspended: true }, { userSuspended: true }, { userId: "b" },
  ]) {
    assert.equal(canHideShopCredit({ ...shop, ...change }, "production", false), false);
    assert.equal(shopCreditWrite({ ...shop, ...change }, false, "production", false), null);
  }
  const internal = { ...shop, rollouts: { hide_badge: { status: "internal", cohort: "internal" } } };
  assert.equal(canHideShopCredit(internal, "production"), false);
  assert.equal(canHideShopCredit(internal, "staging"), true);
  assert.equal(canHideShopCredit({ ...shop, plan: "free" }, "production", true), true);
  assert.equal(canHideShopCredit({ ...shop, plan: "free", rollouts: {} }, "production", true), false);
});

test("credit migration and explicit writes preserve palettes, isolate shops and reject grants changed after authorization", async t => {
  const pg = new PGlite();
  t.after(() => pg.close());
  const db = drizzle(pg);
  await pg.exec(`create table "user" (id text primary key, plan text, plan_until timestamptz, suspended_at timestamptz);
    create table creator_page (id text primary key, user_id text, theme jsonb, is_demo boolean default false, suspended_at timestamptz);
    create table capability_rollout (capability text primary key, status text);
    create table capability_cohort (capability text, creator_page_id text, cohort text);
    insert into "user"(id,plan) values ('a','pro'),('b','pro');
    insert into creator_page(id,user_id,theme) values ('pa','a','{"version":1,"preset":"linen","accent":"clay"}'),('pb','b','{}');
    insert into capability_rollout values ('hide_badge','beta');
    insert into capability_cohort values ('hide_badge','pa','beta'),('hide_badge','pb','beta');`);
  await pg.exec(await readFile(new URL("../db/migrations/0030_shop_credit_preference.sql", import.meta.url), "utf8"));
  const state = async () => (await pg.query("select creator_page_id,hidden from shop_credit_preference order by creator_page_id")).rows;
  const write = async (hidden: boolean, scope = shop) => {
    const query = shopCreditWrite(scope, hidden, "production", false);
    assert.ok(query);
    return (await db.execute(query)).rows.length;
  };
  assert.deepEqual(await state(), []);
  assert.equal(await write(true, { ...shop, creatorPageId: "pb" }), 0);
  assert.equal(await write(true), 1);
  assert.equal(await write(true), 1); // Retrying a save does not toggle it back.
  const saved = [{ creator_page_id: "pa", hidden: true }];
  assert.deepEqual(await state(), saved);
  for (const [change, restore] of [
    ["update capability_rollout set status='paused'", "update capability_rollout set status='beta'"],
    ["update capability_cohort set cohort='revoked' where creator_page_id='pa'", "update capability_cohort set cohort='beta' where creator_page_id='pa'"],
    ["update \"user\" set plan='free' where id='a'", "update \"user\" set plan='pro' where id='a'"],
    ["update \"user\" set plan_until=now() where id='a'", "update \"user\" set plan_until=null where id='a'"],
    ["update \"user\" set suspended_at=now() where id='a'", "update \"user\" set suspended_at=null where id='a'"],
    ["update creator_page set is_demo=true where id='pa'", "update creator_page set is_demo=false where id='pa'"],
    ["update creator_page set suspended_at=now() where id='pa'", "update creator_page set suspended_at=null where id='pa'"],
  ]) {
    await pg.exec(change);
    assert.equal(await write(false), 0, change);
    assert.deepEqual(await state(), saved);
    await pg.exec(restore);
  }
  assert.equal(await write(false), 1);
  assert.deepEqual(await state(), [{ creator_page_id: "pa", hidden: false }]);
  assert.deepEqual((await pg.query("select theme from creator_page where id='pa'")).rows,
    [{ theme: { version: 1, preset: "linen", accent: "clay" } }]);
  await pg.exec("delete from creator_page where id='pa'");
  assert.deepEqual(await state(), []);
});
