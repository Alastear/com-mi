import { readFile, writeFile } from "node:fs/promises";
import { GetObjectCommand, HeadObjectCommand } from "@aws-sdk/client-s3";
import { FixturePreflightError } from "../lib/environment/fixture-preflight";
import { isOrderCode } from "../lib/orders/code";
import { recoverySnapshot, verifySnapshot } from "./recovery.mjs";
import { stagingCommand } from "./staging.mjs";
import { stagingDatabase } from "./staging-db.mjs";
import { stagingStores } from "./staging-storage.mjs";

// One synthetic order per report. The operator creates the isolated restore
// with provider tools. This command never copies data or issues signed links.
await stagingCommand(async ({ env, args, restoring, sourceId }) => {
  const [mode, code, file] = args;
  if (args.length !== 3 || mode !== (restoring ? "verify" : "capture") ||
      !isOrderCode(code) || !file || file.startsWith("-")) {
    throw new FixturePreflightError(["arguments:capture-or-verify-order-code-report"]);
  }
  if (env.NOTIFICATION_OUTBOX !== "sandbox") throw new FixturePreflightError(["target:sandbox-required"]);
  const expected = restoring ? JSON.parse(await readFile(file, "utf8")) : null;
  if (restoring && (expected?.sourceId !== sourceId || !expected?.snapshot)) {
    throw new FixturePreflightError(["recovery:wrong-source-report"]);
  }
  const stores = stagingStores(env);
  const pg = stagingDatabase(env);
  try {
    const snapshot = await recoverySnapshot(pg, code, async key => {
      const input = { Bucket: stores.private.bucket, Key: key };
      const denied = await stores.public.client.send(new HeadObjectCommand(input)).then(
        () => false, error => error?.$metadata?.httpStatusCode === 403,
      );
      const anon = await fetch(`${stores.endpoint}/${input.Bucket}/${key}`, { method: "HEAD", redirect: "error" });
      if (!denied || ![401, 403].includes(anon.status)) throw new FixturePreflightError(["recovery:private-access"]);
      const { Body } = await stores.private.client.send(new GetObjectCommand(input));
      if (!Body || !(Symbol.asyncIterator in Body)) throw new FixturePreflightError(["recovery:missing-object"]);
      return Body;
    });
    if (restoring) verifySnapshot(expected.snapshot, snapshot);
    else await writeFile(file, JSON.stringify({ sourceId, capturedAt: new Date().toISOString(), snapshot }, null, 2),
      { flag: "wx", mode: 0o600 });
    console.log(JSON.stringify({ environment: "staging", mode, checkedAt: new Date().toISOString(),
      migrations: snapshot.migrations, files: snapshot.files.length, releases: snapshot.tables.milestone_delivery.count,
      issuances: snapshot.tables.delivery_issuance.count }));
  } finally {
    stores.close();
    await pg.end();
  }
}, "recovery");
