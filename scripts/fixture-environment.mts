import { FixturePreflightError, loadFixtureEnvironment } from "../lib/environment/fixture-preflight";

/** Call before constructing any database/storage client, including cleanup commands. */
export async function requireFixtureEnvironment(options: { dbOnly?: boolean } = {}) {
  try {
    if (!options.dbOnly && process.argv.slice(2).includes("--confirmed-local-test")) {
      throw new FixturePreflightError(["arguments:explicit-env-files"]);
    }
    return await loadFixtureEnvironment(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof FixturePreflightError ? error.message : "Fixture preflight failed.");
    console.error("Required: --target-env .env.staging.local --production-env .env.production.audit.local");
    if (options.dbOnly) console.error("For an operator-confirmed local test DB: --target-env .env.local --confirmed-local-test");
    process.exit(1);
  }
}
