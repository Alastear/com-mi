import { S3Client } from "@aws-sdk/client-s3";
import { r2Location, type Environment } from "../lib/environment/beta-readiness";
import { FixturePreflightError } from "../lib/environment/fixture-preflight";

export function stagingStores(env: Environment) {
  const location = r2Location(env);
  if (!location) throw new FixturePreflightError(["target:separate-public-private-buckets"]);
  const endpoint = `https://${location.account}.r2.cloudflarestorage.com`;
  const open = (prefix: "R2_PUBLIC" | "R2_PRIVATE") => {
    const bucket = location[`${prefix}_BUCKET`];
    const client = new S3Client({
      region: "auto", endpoint,
      credentials: {
        accessKeyId: env[`${prefix}_ACCESS_KEY_ID`]!.trim(),
        secretAccessKey: env[`${prefix}_SECRET_ACCESS_KEY`]!.trim(),
      },
      requestChecksumCalculation: "WHEN_REQUIRED",
      responseChecksumValidation: "WHEN_REQUIRED",
    });
    return { bucket, client };
  };
  const pub = open("R2_PUBLIC"), priv = open("R2_PRIVATE");
  return {
    endpoint, public: pub, private: priv,
    close() { pub.client.destroy(); priv.client.destroy(); },
  };
}
