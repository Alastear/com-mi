import { FixturePreflightError, loadStagingEnvironment } from "../lib/environment/fixture-preflight";

/** Keep SDK errors (which can include signed URLs, query parameters and
 * credentials) out of terminal output and CI logs. Only static labels escape. */
export async function stagingCommand(
  run: (input: Awaited<ReturnType<typeof loadStagingEnvironment>>) => Promise<void>,
  scope: "staging" | "development-or-staging" | "recovery" = "staging",
) {
  try {
    const input = await loadStagingEnvironment(process.argv.slice(2), undefined, scope === "development-or-staging");
    if (input.restoring && scope !== "recovery") throw new FixturePreflightError(["arguments:unexpected-restore"]);
    await run(input);
  } catch (error) {
    if (error instanceof FixturePreflightError) {
      console.error(error.message);
      console.error("Required: --target-env .env.staging.local --production-env .env.production.audit.local");
    } else {
      console.error("Staging operation failed. Check configuration, permissions, migration history and the last completed step.");
    }
    process.exitCode = 1;
  }
}
