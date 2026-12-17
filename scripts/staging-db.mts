import { fileURLToPath } from "node:url";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";
import { databaseHost, type Environment } from "../lib/environment/beta-readiness";
import { FixturePreflightError } from "../lib/environment/fixture-preflight";

// Pin the connection to the single endpoint checked by the preflight. No
// PGHOST/PGDATABASE fallbacks, URL option forwarding or SQL debug output.
export function stagingDatabase(env: Environment) {
  if (!databaseHost(env)) throw new FixturePreflightError(["target:valid-database-url"]);
  const url = new URL(env.DATABASE_URL!);
  return postgres({
    host: url.hostname, port: Number(url.port || 5432),
    user: decodeURIComponent(url.username), password: decodeURIComponent(url.password),
    database: decodeURIComponent(url.pathname.slice(1)),
    ssl: { rejectUnauthorized: true }, prepare: false, debug: false, max: 1,
    onnotice: () => {}, connect_timeout: 15,
    connection: { application_name: "com-mi-staging", statement_timeout: 60_000, lock_timeout: 5000 },
  });
}

const config = { migrationsFolder: fileURLToPath(new URL("../lib/db/migrations", import.meta.url)) };

/** A timestamp alone does not establish which SQL was applied. Refuse forks,
 * gaps and untracked databases before handing off to the normal Drizzle migrator. */
export async function migrationPlan(pg: postgres.Sql) {
  const files = readMigrationFiles(config);
  const [{ tracked, occupied }] = await pg`select to_regclass('drizzle.__drizzle_migrations') is not null as tracked,
    exists(select from pg_tables where schemaname='public') as occupied`;
  const rows = tracked ? await pg`select hash, created_at from drizzle.__drizzle_migrations order by id` : [];
  if (Boolean(rows.length) !== occupied || rows.some((row, i) =>
    row.hash !== files[i]?.hash || Number(row.created_at) !== files[i]?.folderMillis)) {
    throw new FixturePreflightError(["database:unexpected-migration-history"]);
  }
  return { applied: rows.length, pending: files.length - rows.length };
}

export async function applyMigrations(pg: postgres.Sql) {
  const before = await migrationPlan(pg);
  if (before.pending) await migrate(drizzle(pg), config);
  const after = await migrationPlan(pg);
  if (after.pending) throw new FixturePreflightError(["database:incomplete-migration"]);
  return after;
}
