import { neon } from "@neondatabase/serverless";
import { FixturePreflightError } from "../lib/environment/fixture-preflight";
import { stagingCommand } from "./staging.mjs";

await stagingCommand(async ({ env, args }) => {
  if (args.length !== 1) throw new FixturePreflightError(["arguments:expected-test-account"]);
  const sql = neon(env.DATABASE_URL!);
  const rows = await sql`update "user" set role='admin', updated_at=now()
    where id=(select id from "user" where (email=${args[0]} or handle=${args[0]})
      and (email like '%@example.invalid' or (id='e2e_user_0001' and email='e2e-test@commi.local'))) returning id`;
  if (!rows.length) throw new FixturePreflightError(["fixture:missing-test-account"]);
  console.log("Test account updated.");
}, "development-or-staging");
