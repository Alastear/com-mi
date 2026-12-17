import { neon } from "@neondatabase/serverless";
import { FixturePreflightError } from "../lib/environment/fixture-preflight";
import { stagingCommand } from "./staging.mjs";

await stagingCommand(async ({ env, args }) => {
  if (args.length) throw new FixturePreflightError(["arguments:unexpected"]);
  const url = new URL(env.DATABASE_URL!);
  const sql = neon(env.DATABASE_URL!);
  const t0 = Date.now();
  const [row] = await sql`select current_database() as db, current_setting('server_version_num')::int as version,
    (select count(*)::int from pg_tables where schemaname='public') as tables`;
  if (row.db !== decodeURIComponent(url.pathname.slice(1))) throw new FixturePreflightError(["database:unexpected-name"]);
  console.log(JSON.stringify({ environment: env.APP_ENV, pooled: url.hostname.includes("-pooler."),
    latencyMs: Date.now() - t0, postgresVersion: row.version, publicTables: row.tables }));
}, "development-or-staging");
