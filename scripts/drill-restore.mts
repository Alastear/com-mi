import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createReadStream } from "node:fs";
import { cp, mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import postgres from "postgres";
import { checkRestoredAccess, jobs, seedDrill } from "./drill-fixture.mjs";
import { recoverySnapshot, verifySnapshot } from "./recovery.mjs";
import { applyMigrations, migrationPlan } from "./staging-db.mjs";

// There is deliberately no connection-string, bucket or directory argument.
// initdb/pg_ctl/pg_dump/pg_restore must be from the same installation on PATH.
assert.equal(process.argv.length, 2, "Usage: pnpm beta:drill");
const root = await mkdtemp(join(resolve(tmpdir()), "cm-"));
const host = join(root, "pg"), port = 55439;
const input = join(root, "objects"), copy = join(root, "backup"), output = join(root, "restored");
const archive = join(root, "drill.dump");
const run = (program: string, ...args: string[]) => execFileSync(program, args, {
  cwd: root, encoding: "utf8", timeout: 90_000,
  env: { PATH: process.env.PATH, LC_ALL: "C", HOME: root, TZ: "UTC", NODE_ENV: "test" },
});
const connect = (user: string, database: string) => postgres({
  host, port, user, database, password: "unused", ssl: false, prepare: false, max: 1,
  debug: false, onnotice: () => {}, connect_timeout: 5, connection: { statement_timeout: 60_000 },
});
const reader = (dir: string) => async (key: string) => createReadStream(join(dir, key));
const snapshots = async (pg: postgres.Sql, dir: string) => {
  const result = [];
  for (const job of jobs) result.push(await recoverySnapshot(pg, job.code, reader(dir)));
  return result;
};
const elapsed = (start: number) => Math.ceil(performance.now() - start);
const clients: postgres.Sql[] = [];
let started = false;
try {
  assert.ok(Buffer.byteLength(`${host}/.s.PGSQL.${port}`) < 104, "Use a shorter TMPDIR for the private Unix socket");
  run("initdb", "-D", host, "-U", "drill_admin", "--encoding=UTF8", "--locale=C", "--auth-local=trust", "--auth-host=reject");
  run("pg_ctl", "-D", host, "-l", join(root, "server.log"), "-o",
    `-c listen_addresses= -k . -p ${port} -c cluster_name=com-mi-drill`, "-w", "start");
  started = true;
  const admin = connect("drill_admin", "postgres");
  clients.push(admin);
  const [server] = await admin`select inet_server_addr() is null and current_setting('listen_addresses')=''
    and current_setting('cluster_name')='com-mi-drill' as isolated, current_setting('server_version') as version`;
  assert.equal(server.isolated, true);
  await admin`create role drill_source login`;
  await admin`create role drill_destination login`;
  await admin`create database source owner drill_source`;
  const source = connect("drill_source", "source");
  clients.push(source);
  const plan = await applyMigrations(source);
  assert.deepEqual(await applyMigrations(source), plan);
  await seedDrill(source, async (key, bytes) => {
    const path = join(input, key);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, bytes, { flag: "wx", mode: 0o600 });
  });
  const frozenAt = new Date().toISOString(), freeze = performance.now();
  const expected = await snapshots(source, input);
  const clientArgs = ["-h", host, "-p", String(port), "--no-password"];
  run("pg_dump", ...clientArgs, "-U", "drill_source", "-d", "source", "-Fc", "-f", archive);
  await cp(input, copy, { recursive: true });
  const backupMs = elapsed(freeze);
  // Known writes AFTER the recovery point must not appear in either restore.
  await source`insert into message(id,order_id,body) values('after-cut',${jobs[0].id},'not backed up')`;
  await writeFile(join(input, "after-cut"), "not backed up");
  await source.end();
  await admin`alter database source allow_connections false`;
  await rename(input, join(root, "offline"));

  const outage = performance.now(), recoveryPointAgeMs = elapsed(freeze);
  await admin`create database destination owner drill_destination`;
  run("pg_restore", ...clientArgs, "-U", "drill_destination", "-d", "destination",
    "--single-transaction", "--no-owner", "--no-privileges", archive);
  await cp(copy, output, { recursive: true });
  const restored = connect("drill_destination", "destination");
  clients.push(restored);
  assert.equal((await restored`select current_user='drill_destination' and current_database()='destination'
    and not exists(select from pg_tables where schemaname in ('public','drizzle') and tableowner<>current_user) as ok`)[0].ok, true);
  assert.equal((await restored`select id from message where id='after-cut'`).length, 0);
  await assert.rejects(readFile(join(output, "after-cut")), { code: "ENOENT" });
  await checkRestoredAccess(restored);
  const actual = await snapshots(restored, output);
  for (const [i, snapshot] of actual.entries()) verifySnapshot(expected[i], snapshot);
  const restoreAndVerifyMs = elapsed(outage);

  // Exercise failure paths on the disposable destination AFTER timing the
  // successful restore. Missing and same-length altered files must both fail.
  const { id, code } = jobs[0];
  const [{ pathname }] = await restored`select pathname from media where order_id=${id} and kind='final'`;
  const file = join(output, pathname), good = await readFile(file);
  const verify = async () => verifySnapshot(expected[0], await recoverySnapshot(restored, code, reader(output)));
  await rm(file);
  await assert.rejects(verify(), { code: "ENOENT" });
  const bad = Buffer.from(good);
  bad[bad.length - 1] ^= 1;
  await writeFile(file, bad);
  await assert.rejects(verify(), /snapshot-mismatch:files/);
  await writeFile(file, good);
  const unpaid = jobs[1];
  const inspectUnpaid = () => recoverySnapshot(restored, unpaid.code, reader(output));
  await restored`update media set status='orphan' where order_id=${unpaid.id} and kind='final'`;
  await assert.rejects(inspectUnpaid(), /recovery:release/);
  await restored`update media set status='linked' where order_id=${unpaid.id} and kind='final'`;
  await restored`delete from order_reference where order_id=${unpaid.id}`;
  await assert.rejects(inspectUnpaid(), /recovery:reference-inventory/);
  await restored`delete from delivery_issuance where delivery_id in (select id from delivery where order_id=${id} and left(id,4)='dlv_')`;
  await assert.rejects(verify(), /snapshot-mismatch:delivery_issuance/);
  await restored`update "order" set amount_paid_cents=0 where id=${id}`;
  await assert.rejects(verify(), /ledger-or-consent/);
  await restored`update drizzle.__drizzle_migrations set hash='mismatch' where id=1`;
  await assert.rejects(migrationPlan(restored), /unexpected-migration-history/);

  const count = (table: string) => actual.reduce((sum, item) => sum + item.tables[table].count, 0);
  console.log(JSON.stringify({
    environment: "local-only", postgres: server.version, migrations: plan.applied, frozenAt,
    backupMs, recoveryPointAgeMs, restoreAndVerifyMs, orders: actual.length,
    agreements: count("milestone_agreement_version"), allocations: count("payment_allocation"),
    releases: count("milestone_delivery"), issuances: count("delivery_issuance"), references: count("order_reference"),
    filesVerifiedBySha256: actual.flatMap(s => s.files).length,
    postSnapshotExcluded: { messages: 1, files: 1 },
    negativeChecks: ["missing", "same-size corruption", "locked original", "reference", "issuance", "ledger", "migration"],
  }, null, 2));
} finally {
  await Promise.allSettled(clients.map(pg => pg.end({ timeout: 2 })));
  if (started) run("pg_ctl", "-D", host, "-m", "fast", "-w", "stop");
  await rm(root, { recursive: true, force: true });
}
