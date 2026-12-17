import { readFile } from "node:fs/promises";
import { parseEnv } from "node:util";
import { checkBetaEnvironment } from "../lib/environment/beta-readiness";
import { FixturePreflightError, loadStagingEnvironment } from "../lib/environment/fixture-preflight";

// Deliberately do not load process.env or merge .env.local fallbacks.
// A partial target file must fail instead of silently inheriting production resources.
const args = process.argv.slice(2);
if (![2, 3].includes(args.length) || args.some((arg) => !arg || arg.startsWith("-"))) {
  console.error("Usage: pnpm beta:check <target-env-file> <production-baseline-env-file> [restore-env-file]");
  process.exit(1);
}
async function readEnv(path: string) {
  try { return parseEnv(await readFile(path, "utf8")); }
  catch { return {}; } // Never print file contents, paths, connection strings or parser errors.
}
const [target, production] = await Promise.all(args.slice(0, 2).map(readEnv));
const checks = checkBetaEnvironment(target, production);
for (const { check, passed } of checks) console.log(`${passed ? "PASS" : "BLOCKED"} ${check}`);
const failed = checks.filter((check) => !check.passed).length;
console.log(`Configuration checks: ${checks.length - failed}/${checks.length} passed.`);
if (args[2] && !failed) {
  try {
    await loadStagingEnvironment(["--target-env", args[0], "--production-env", args[1], "--restore-env", args[2]]);
    console.log("PASS restore configuration compared against both source and production.");
  } catch (error) {
    console.error(error instanceof FixturePreflightError ? error.message : "BLOCKED restore configuration.");
    process.exitCode = 1;
  }
}
console.log("Offline checks only. Staging restore, permissions and end-to-end flows still require verification.");
if (failed) process.exitCode = 1;
