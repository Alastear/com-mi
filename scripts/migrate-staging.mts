import { FixturePreflightError } from "../lib/environment/fixture-preflight";
import { stagingCommand } from "./staging.mjs";
import { applyMigrations, migrationPlan, stagingDatabase } from "./staging-db.mjs";

await stagingCommand(async ({ env, args }) => {
  if (args.length && (args.length !== 1 || args[0] !== "--apply")) {
    throw new FixturePreflightError(["arguments:expected-optional-apply"]);
  }
  const pg = stagingDatabase(env);
  try {
    const apply = args[0] === "--apply";
    const plan = await (apply ? applyMigrations(pg) : migrationPlan(pg));
    console.log(JSON.stringify({ environment: env.APP_ENV, mode: apply ? "apply" : "read-only", ...plan }));
  } finally {
    await pg.end();
  }
}, "development-or-staging");
