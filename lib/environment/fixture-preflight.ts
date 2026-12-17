import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { parseEnv } from "node:util";
import { checkBetaEnvironment, databaseHost, type Environment } from "./beta-readiness";

export class FixturePreflightError extends Error {
  constructor(public readonly checks: readonly string[]) {
    super(`Fixture preflight blocked: ${checks.join(", ")}`);
    this.name = "FixturePreflightError";
  }
}

const readFileText = (path: string) => readFile(path, "utf8");

/** Storage, recovery and migrations never accept the DB-only local override.
 * In verify mode the source is configuration only: connect to the restore
 * destination only after checking all three pairs of environments. */
export async function loadStagingEnvironment(
  argv: readonly string[],
  read: (path: string) => Promise<string> = readFileText,
  allowDevelopment = false,
): Promise<{ env: Environment; args: string[]; restoring: boolean; sourceId: string }> {
  if (argv.includes("--confirmed-local-test")) throw new FixturePreflightError(["arguments:explicit-env-files"]);
  const files = new Map<string, string>();
  const once = async (path: string) => {
    if (!files.has(path)) files.set(path, await read(path));
    return files.get(path)!;
  };
  const { env: source, args } = await loadFixtureEnvironment(argv, once);
  const at = args.indexOf("--restore-env");
  if (source.APP_ENV !== "staging" && !(allowDevelopment && at === -1 && source.APP_ENV === "development")) {
    throw new FixturePreflightError(["target:staging-required"]);
  }
  // Bind the saved evidence to the original source, even if the operator
  // accidentally reverses --restore-env and --target-env on verification.
  const sourceId = createHash("sha256").update(JSON.stringify([
    databaseHost(source), new URL(source.DATABASE_URL!).pathname,
    source.R2_ACCOUNT_ID!.trim().toLowerCase(), source.R2_PRIVATE_BUCKET!.trim(),
  ])).digest("hex");
  if (at === -1) return { env: source, args, restoring: false, sourceId };
  const [, path] = args.splice(at, 2);
  if (!path || path.startsWith("-") || args.includes("--restore-env")) {
    throw new FixturePreflightError(["arguments:restore-file"]);
  }
  const baseline = argv[argv.indexOf("--production-env") + 1];
  const { env } = await loadFixtureEnvironment(["--target-env", path, "--production-env", baseline], once);
  if (env.APP_ENV !== "staging") throw new FixturePreflightError(["restore:staging-required"]);
  if (env.NOTIFICATION_OUTBOX !== "sandbox" || source.NOTIFICATION_OUTBOX !== "sandbox") {
    throw new FixturePreflightError(["restore:sandbox-required"]);
  }
  const failed = checkBetaEnvironment(env, source, "staging").filter(check => !check.passed);
  if (failed.length) throw new FixturePreflightError(failed.map(check => `restore:${check.check}`));
  return { env, args, restoring: true, sourceId };
}

/** Load only explicitly named files. Never inherit shell or dotenv defaults. */
export async function loadFixtureEnvironment(
  argv: readonly string[],
  read: (path: string) => Promise<string> = readFileText,
): Promise<{ env: Readonly<Record<string, string | undefined>>; args: string[] }> {
  const paths = new Map<string, string>();
  const args: string[] = [];
  let confirmedLocal = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--confirmed-local-test") {
      if (confirmedLocal) throw new FixturePreflightError(["arguments:duplicate-local-confirmation"]);
      confirmedLocal = true;
    } else if (arg === "--target-env" || arg === "--production-env") {
      const value = argv[++i];
      if (!value || value.startsWith("--") || paths.has(arg)) {
        throw new FixturePreflightError(["arguments:explicit-env-files"]);
      }
      paths.set(arg, value);
    } else {
      args.push(arg);
    }
  }
  const targetPath = paths.get("--target-env");
  const productionPath = paths.get("--production-env");
  if (!targetPath || (!productionPath && !confirmedLocal) || (productionPath && confirmedLocal)) throw new FixturePreflightError(["arguments:explicit-env-files"]);
  let target: Record<string, string | undefined>, production: Record<string, string | undefined>;
  try {
    target = parseEnv(await read(targetPath));
    production = productionPath ? parseEnv(await read(productionPath)) : {};
  } catch {
    // Filesystem/parser errors can contain private paths or file contents.
    throw new FixturePreflightError(["configuration:read-failed"]);
  }
  // Explicit operator attestation for a DB-only local test run. This is not staging isolation certification.
  if (confirmedLocal) {
    let valid = false;
    try {
      const app = new URL(target.NEXT_PUBLIC_APP_URL ?? "");
      const database = new URL(target.DATABASE_URL ?? "");
      valid = [undefined, "development"].includes(target.APP_ENV) && target.VERCEL_ENV !== "production" &&
        ["localhost", "127.0.0.1", "[::1]"].includes(app.hostname) &&
        ["http:", "https:"].includes(app.protocol) && ["postgres:", "postgresql:"].includes(database.protocol);
    } catch { /* Fail closed; do not expose URL values. */ }
    if (!valid) throw new FixturePreflightError(["target:confirmed-local-test-only"]);
    return { env: Object.freeze({ ...target, EMAIL_FROM: "", RESEND_API_KEY: "", VAPID_PRIVATE_KEY: "" }), args };
  }
  const failed = checkBetaEnvironment(target, production).filter(check => !check.passed);
  if (failed.length) throw new FixturePreflightError(failed.map(check => check.check));
  return { env: Object.freeze(target), args };
}
