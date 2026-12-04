import "server-only";
import { createHash } from "node:crypto";
import { DeleteObjectCommand, HeadObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { ServerConfigError } from "../env.ts";

export function createUploadStorage() {
  const { S3_ENDPOINT, S3_REGION, S3_BUCKET, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY } = process.env;
  if (!S3_ENDPOINT || !S3_REGION || !S3_BUCKET || !S3_ACCESS_KEY_ID || !S3_SECRET_ACCESS_KEY) {
    throw new ServerConfigError("Private upload storage is not configured");
  }
  let endpoint: URL;
  try { endpoint = new URL(S3_ENDPOINT); }
  catch { throw new ServerConfigError("S3_ENDPOINT must be a valid URL"); }
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(endpoint.hostname);
  if (endpoint.href !== endpoint.origin + "/" ||
      (endpoint.protocol !== "https:" && !(endpoint.protocol === "http:" && local && process.env.NODE_ENV !== "production"))) {
    throw new ServerConfigError("S3_ENDPOINT must be an HTTPS origin or a development loopback HTTP origin");
  }
  const client = new S3Client({
    endpoint: endpoint.origin,
    region: S3_REGION,
    credentials: { accessKeyId: S3_ACCESS_KEY_ID, secretAccessKey: S3_SECRET_ACCESS_KEY },
    forcePathStyle: true,
    maxAttempts: 1,
    requestChecksumCalculation: "WHEN_REQUIRED",
  });

  return {
    async put(key: string, bytes: Buffer, mime: string) {
      await client.send(new PutObjectCommand({
        Bucket: S3_BUCKET,
        Key: key,
        Body: bytes,
        ContentType: mime,
        ContentLength: bytes.length,
        ContentMD5: createHash("md5").update(bytes).digest("base64"),
        IfNoneMatch: "*",
      }), { abortSignal: AbortSignal.timeout(30_000) });
    },
    async remove(key: string) {
      await client.send(new DeleteObjectCommand({ Bucket: S3_BUCKET, Key: key }), { abortSignal: AbortSignal.timeout(15_000) });
      try {
        await client.send(new HeadObjectCommand({ Bucket: S3_BUCKET, Key: key }), { abortSignal: AbortSignal.timeout(15_000) });
      } catch (error) {
        if (error instanceof Error && "$metadata" in error &&
            (error.$metadata as { httpStatusCode?: number }).httpStatusCode === 404) return;
        throw error;
      }
      throw new Error("Private object still exists after deletion");
    },
    close() { client.destroy(); },
  };
}
