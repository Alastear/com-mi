import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { checkBetaEnvironment } from "./beta-readiness";

function environment(name: string) {
  return {
    APP_ENV: name === "prod" ? "production" : "staging", SITE_NOINDEX: "1",
    DATABASE_URL: `postgresql://user:${name}-fake@ep-${name}-pooler.example.test/db`,
    BETTER_AUTH_SECRET: `${name}-auth`, CRON_SECRET: `${name}-cron`,
    NEXT_PUBLIC_APP_URL: `https://${name}.example.test`, BETTER_AUTH_URL: `https://${name}.example.test`,
    R2_ACCOUNT_ID: "a".repeat(32), R2_PUBLIC_BUCKET: `${name}-public`, R2_PRIVATE_BUCKET: `${name}-private`,
    R2_PUBLIC_BASE_URL: `https://${name}-assets.example.test`,
    R2_PUBLIC_ACCESS_KEY_ID: `${name}-public-key`, R2_PRIVATE_ACCESS_KEY_ID: `${name}-private-key`,
    R2_PUBLIC_SECRET_ACCESS_KEY: `${name}-public-secret`, R2_PRIVATE_SECRET_ACCESS_KEY: `${name}-private-secret`,
  };
}
const target = environment("stage"), production = environment("prod");
const failed = (env: Record<string, string> = target, baseline: Record<string, string> | undefined = production) => checkBetaEnvironment(env, baseline).filter((check) => !check.passed).map((check) => check.check);

describe("offline staging preflight", () => {
  it("accepts a complete separated configuration without probing resources", () => assert.deepEqual(failed(), []));
  it("does not treat noindex or a missing production baseline as proof of isolation", () => {
    assert.ok(failed({ ...target, APP_ENV: "" }).includes("target:explicit-non-production"));
    assert.ok(checkBetaEnvironment(target).some((check) => !check.passed && check.check === "isolated:database-host"));
    assert.ok(failed(target, { ...production, APP_ENV: "" }).includes("baseline:explicit-production-file"));
  });
  it("recognizes pooled/direct URLs and alternate credentials as the same database host", () => {
    assert.ok(failed({ ...target, DATABASE_URL: "postgres://other:fake@ep-prod.example.test/other" }).includes("isolated:database-host"));
    assert.ok(failed({ ...target, DATABASE_URL: "not a url" }).includes("target:valid-database-url"));
  });
  it("does not certify DNS aliases, libpq redirection or secret reuse across purposes", () => {
    for (const DATABASE_URL of [
      "postgres://other:fake@EP-PROD.EXAMPLE.TEST./other",
      target.DATABASE_URL + "?host=ep-prod.example.test",
      target.DATABASE_URL + "?options=endpoint%3Dep-prod",
      "postgres://other:fake@ep-stage.example.test:0/db",
      "postgres://u:p@ep-stage.example.test,ep-prod.example.test/db",
    ]) assert.ok(failed({ ...target, DATABASE_URL }).includes("isolated:database-host"));
    assert.deepEqual(failed({ ...target, DATABASE_URL: target.DATABASE_URL + "?sslmode=require&channel_binding=require" }), []);
    assert.ok(failed({ ...target, DATABASE_URL: target.DATABASE_URL.replace("stage-fake", "prod%2Dfake") }).includes("isolated:database-password"));
    assert.ok(failed({ ...target, CRON_SECRET: ` ${production.BETTER_AUTH_SECRET} ` }).includes("isolated:CRON_SECRET"));
    assert.ok(failed({ ...target, R2_PUBLIC_SECRET_ACCESS_KEY: target.R2_PRIVATE_SECRET_ACCESS_KEY }).length);
    assert.ok(failed({ ...target, R2_ACCOUNT_ID: "A".repeat(32), R2_PRIVATE_BUCKET: "prod-public " }).includes("isolated:R2_PRIVATE_BUCKET"));
    assert.ok(failed({ ...target, R2_PUBLIC_BASE_URL: "https://prod.example.test." }).includes("isolated:public-storage-origin"));
  });
  it("requires a separate OAuth client and secret when login is enabled", () => {
    const google = { GOOGLE_CLIENT_ID: "stage-id", GOOGLE_CLIENT_SECRET: "stage-secret" };
    const prod = { ...production, GOOGLE_CLIENT_ID: "prod-id", GOOGLE_CLIENT_SECRET: "prod-secret" };
    assert.ok(failed({ ...target, ...google }).includes("isolated:google-oauth"));
    assert.ok(failed({ ...target, ...google, GOOGLE_CLIENT_ID: prod.GOOGLE_CLIENT_ID }, prod).length);
    assert.ok(failed({ ...target, ...google, GOOGLE_CLIENT_SECRET: prod.GOOGLE_CLIENT_SECRET }, prod).length);
    assert.deepEqual(failed({ ...target, ...google }, prod), []);
  });
  it("catches swapped production buckets and storage credentials", () => {
    const failures = failed({ ...target, R2_PUBLIC_BUCKET: production.R2_PRIVATE_BUCKET, R2_PUBLIC_ACCESS_KEY_ID: production.R2_PRIVATE_ACCESS_KEY_ID, BETTER_AUTH_SECRET: production.BETTER_AUTH_SECRET });
    for (const key of ["R2_PUBLIC_BUCKET", "R2_PUBLIC_ACCESS_KEY_ID", "BETTER_AUTH_SECRET"]) assert.ok(failures.includes(`isolated:${key}`));
    for (const change of [{ R2_ACCOUNT_ID: "<account-id>" }, { R2_PRIVATE_BUCKET: "invalid/path" },
      { R2_PUBLIC_BUCKET: "InvalidName" }, { R2_PRIVATE_BUCKET: "-invalid" }]) {
      assert.ok(failed({ ...target, ...change }).includes("target:separate-public-private-buckets"));
      assert.ok(failed(target, { ...production, ...change }).includes("isolated:R2_PRIVATE_BUCKET"));
    }
    assert.deepEqual(failed({ ...target, R2_ACCOUNT_ID: "b".repeat(32), R2_PRIVATE_BUCKET: production.R2_PRIVATE_BUCKET }), []);
  });
  it("blocks a rotated token for the same legacy store, including swapped stores", () => {
    const staging = { ...target, BLOB_READ_WRITE_TOKEN: "vercel_blob_rw_qaPublic_mock", BLOB_PRIVATE_READ_WRITE_TOKEN: "vercel_blob_rw_qaPrivate_mock" };
    assert.deepEqual(failed(staging), []);
    const baseline = { ...production, BLOB_READ_WRITE_TOKEN: "vercel_blob_rw_QAPRIVATE_rotated" };
    assert.ok(failed(staging, baseline).includes("isolated:blob-stores"));
    assert.ok(failed({ ...staging, BLOB_PRIVATE_READ_WRITE_TOKEN: "vercel_blob_rw_qaPublic_other" }).length);
  });
  it("requires noindex, matching auth origin and outbound email disabled", () => {
    const checks = checkBetaEnvironment({ ...target, SITE_NOINDEX: "0", BETTER_AUTH_URL: production.BETTER_AUTH_URL, EMAIL_FROM: "test@example.test" }, production);
    for (const key of ["noindex", "app-and-auth-origin", "outbound-email-disabled"]) assert.ok(checks.some((check) => !check.passed && check.check === `target:${key}`));
    for (const NOTIFICATION_OUTBOX of ["", "sandbox"]) {
      assert.deepEqual(failed({ ...target, NOTIFICATION_OUTBOX, RESEND_API_KEY: "mock" }), ["target:outbound-email-disabled"]);
    }
  });
  it("allows localhost development but requires HTTPS on staging", () => {
    const local = { ...target, APP_ENV: "development", NEXT_PUBLIC_APP_URL: "http://localhost:3450", BETTER_AUTH_URL: "http://localhost:3450" };
    assert.deepEqual(failed(local), []);
    assert.ok(failed({ ...local, APP_ENV: "staging" }).includes("target:app-and-auth-origin"));
  });
  it("only allows simulated Discord paired with REL and a separate encryption key", () => {
    const pilot = { ...target, NOTIFICATION_OUTBOX: "sandbox", DISCORD_DELIVERY: "sandbox",
      DISCORD_WEBHOOK_KEY_V1: Buffer.alloc(32, 42).toString("base64") };
    assert.deepEqual(failed(pilot), []);
    assert.ok(failed(pilot, { ...production, DISCORD_WEBHOOK_KEY_V1: pilot.DISCORD_WEBHOOK_KEY_V1 }).includes("isolated:DISCORD_WEBHOOK_KEY_V1"));
    assert.ok(failed({ ...pilot, NOTIFICATION_OUTBOX: "resend" }).includes("target:outbox-sandbox-or-off"));
    assert.ok(failed({ ...pilot, DISCORD_DELIVERY: "webhook" }).includes("target:discord-sandbox-or-off"));
    assert.ok(failed({ ...pilot, DISCORD_WEBHOOK_KEY_V1: "" }).includes("configured:DISCORD_WEBHOOK_KEY_V1"));
  });
  it("allows simulated push only with REL, an isolated encryption key and no private VAPID key", () => {
    const key = Buffer.alloc(32, 13).toString("base64");
    const pilot = { ...target, NOTIFICATION_OUTBOX: "sandbox", WEB_PUSH_DELIVERY: "sandbox", WEB_PUSH_KEY_V1: key };
    assert.deepEqual(failed(pilot), []);
    const blocked: Record<string, string>[] = [{ NOTIFICATION_OUTBOX: "" }, { WEB_PUSH_DELIVERY: "vapid" }, { VAPID_PRIVATE_KEY: "no" }];
    for (const change of blocked) {
      assert.ok(failed({ ...pilot, ...change }).includes("target:push-sandbox-or-off"));
    }
    assert.ok(failed({ ...pilot, WEB_PUSH_KEY_V1: "invalid" }).includes("configured:WEB_PUSH_KEY_V1"));
    assert.ok(failed(pilot, { ...production, WEB_PUSH_KEY_V1: key }).includes("isolated:WEB_PUSH_KEY_V1"));
    assert.ok(failed({ ...pilot, DISCORD_WEBHOOK_KEY_V1: key }).includes("isolated:WEB_PUSH_KEY_V1"));
    assert.ok(!JSON.stringify(checkBetaEnvironment(pilot, production)).includes(key));
  });
  it("never returns secret values or connection strings", () => {
    const result = JSON.stringify(checkBetaEnvironment(target, production));
    for (const value of Object.values(target).filter((value) => value.length > 12)) assert.equal(result.includes(value), false);
  });
});
