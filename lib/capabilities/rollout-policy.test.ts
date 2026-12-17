import assert from "node:assert/strict";
import { test } from "node:test";
import { CAPABILITIES } from "./registry";
import { evaluateCapability, type CapabilityContext } from "./policy";
import { resolveRollout, RolloutInput } from "./rollout-policy";
import { maySaveShopTheme, themeAccess, visibleShopTheme } from "@/lib/shop/theme-policy";
import { DEFAULT_SHOP_THEME, presetTheme, type ShopTheme } from "@/lib/shop/theme";
const owner: CapabilityContext = { userId: "a", ownerUserId: "a", plan: "pro", planUntil: null, userSuspended: false, shopSuspended: false, inInternalCohort: false, inBetaCohort: false };
function access(status?: string, cohort?: string, env?: string, operation: "write" | "read_existing" = "write") {
  const resolved = resolveRollout(CAPABILITIES.crm, owner, status, cohort, env);
  return evaluateCapability(resolved.definition, resolved.context, operation);
}
test("rollout defaults to unavailable and never grants live through the store", () => {
  assert.equal(access().allowed, false);
  assert.equal(access("live", "beta", "production").allowed, false);
  assert.equal(access("unknown", "internal", "staging").allowed, false);
  const other = resolveRollout({ ...CAPABILITIES.milestones, implemented: false }, owner, "beta", "beta", "production");
  assert.equal(evaluateCapability(other.definition, other.context, "write").allowed, false);
});
test("internal requires a testing environment and explicit membership", () => {
  assert.equal(access("internal", "internal", "staging").allowed, true);
  for (const env of [undefined, "production", "preview"]) assert.equal(access("internal", "internal", env).allowed, false);
  assert.equal(access("internal", "beta", "staging").allowed, false);
  assert.equal(access("internal", "revoked", "production", "read_existing").allowed, true);
});
test("beta membership, revocation and pause apply independently of paid plans", () => {
  assert.equal(access("beta", "beta", "production").allowed, true);
  for (const cohort of [undefined, "revoked", "unknown", "internal"]) assert.equal(access("beta", cohort, "production").allowed, false);
  assert.equal(access("paused", "beta", "production").allowed, false);
  assert.equal(access("paused", "revoked", "production", "read_existing").allowed, true);
  const resolved = resolveRollout(CAPABILITIES.crm, { ...owner, userId: "intruder" }, "beta", "beta", "production");
  assert.equal(evaluateCapability(resolved.definition, resolved.context, "read_existing").allowed, false);
});
test("admin inputs require a reason, bounded version and supported state", () => {
  const valid = { kind: "release", capability: "crm", status: "paused", reason: "Incident review", version: 0 };
  assert.ok(RolloutInput.safeParse(valid).success);
  assert.ok(RolloutInput.safeParse({ ...valid, capability: "analytics" }).success);
  assert.ok(RolloutInput.safeParse({ ...valid, capability: "csv_export" }).success);
  assert.ok(RolloutInput.safeParse({ ...valid, capability: "themes" }).success);
  assert.ok(RolloutInput.safeParse({ ...valid, capability: "hide_badge" }).success);
  assert.ok(RolloutInput.safeParse({ ...valid, capability: "custom_brief" }).success);
  assert.ok(RolloutInput.safeParse({ ...valid, capability: "reference_uploads" }).success);
  assert.ok(RolloutInput.safeParse({ ...valid, capability: "notification_outbox" }).success);
  assert.ok(RolloutInput.safeParse({ ...valid, capability: "discord" }).success);
  assert.ok(RolloutInput.safeParse({ ...valid, capability: "web_push" }).success);
  assert.ok(RolloutInput.safeParse({ ...valid, capability: "waitlist" }).success);
  assert.ok(RolloutInput.safeParse({ ...valid, capability: "listings" }).success);
  assert.ok(RolloutInput.safeParse({ ...valid, capability: "auctions" }).success);
  assert.ok(RolloutInput.safeParse({ ...valid, capability: "milestones" }).success);
  assert.equal("notification_outbox" in CAPABILITIES, false);
  for (const change of [{ status: "live" }, { status: "planned" }, { capability: "unregistered" }, { reason: " " }, { version: -1 }, { version: 1.5 }]) assert.equal(RolloutInput.safeParse({ ...valid, ...change }).success, false);
});

test("pilot access governs presets; custom accents require the current plan and survive downgrade or pause", () => {
  const options = { betaFreePro: false, now: new Date("2026-12-01T00:00:00Z") };
  const shop = { ...owner, isDemo: false, rollouts: { themes: { status: "beta", cohort: "beta" } } };
  const stored: ShopTheme = { version: 1, preset: "linen", accent: "teal" };
  const basic = presetTheme("linen");
  for (const overrides of [{ plan: "free" }, { plan: "pro", planUntil: options.now }]) {
    const access = themeAccess({ ...shop, ...overrides }, "production", options);
    assert.equal(access, "preset");
    assert.deepEqual(visibleShopTheme(stored, access), basic);
    assert.equal(maySaveShopTheme(basic, access), true);
    assert.equal(maySaveShopTheme(stored, access), false);
  }
  for (const overrides of [{ rollouts: {} }, { isDemo: true }, { userSuspended: true }, { ownerUserId: "b" },
    { rollouts: { themes: { status: "beta", cohort: "revoked" } } }, { rollouts: { themes: { status: "paused", cohort: "beta" } } }]) {
    const access = themeAccess({ ...shop, ...overrides }, "production", options);
    assert.equal(access, "off");
    assert.deepEqual(visibleShopTheme(stored, access), DEFAULT_SHOP_THEME);
    assert.equal(maySaveShopTheme(basic, access), false);
  }
  for (const plan of ["pro", "studio"]) {
    const access = themeAccess({ ...shop, plan }, "production", options);
    assert.equal(access, "accent");
    assert.deepEqual(visibleShopTheme(stored, access), stored);
    assert.equal(maySaveShopTheme(stored, access), true);
  }
  assert.equal(themeAccess({ ...shop, plan: "free" }, "production", { ...options, betaFreePro: true }), "accent");
  assert.equal(CAPABILITIES.themes.status, "planned");
});
