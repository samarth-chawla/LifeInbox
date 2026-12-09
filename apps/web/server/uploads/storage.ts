import "server-only";
import { createHash } from "node:crypto";
import { addAbortSignal, Readable } from "node:stream";
import { AbortMultipartUploadCommand, DeleteObjectCommand, GetObjectCommand, HeadObjectCommand,
  ListMultipartUploadsCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { Upload } from "@aws-sdk/lib-storage";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { maxSupportedUploadBytes } from "../../lib/uploads.ts";
import { ServerConfigError } from "../env.ts";
import { downloadDisposition } from "./download-name.ts";

export class StoredFileMismatch extends Error {}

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

  async function archiveUploads(key: string, signal: AbortSignal) {
    const { Uploads, IsTruncated } = await client.send(new ListMultipartUploadsCommand({
      Bucket: S3_BUCKET, Prefix: key,
    }), { abortSignal: signal });
    if (IsTruncated) throw new Error("Too many multipart uploads for an export key");
    return (Uploads ?? []).filter((upload) => upload.Key === key);
  }

  return {
    async read(key: string, sizeBytes: number, signal: AbortSignal) {
      if (sizeBytes < 1 || sizeBytes > maxSupportedUploadBytes) throw new StoredFileMismatch();
      const response = await client.send(new GetObjectCommand({ Bucket: S3_BUCKET, Key: key }), { abortSignal: signal });
      if (!(response.Body instanceof Readable)) throw new Error("Object stream unavailable");
      const body = response.Body;
      try {
        if (response.ContentLength !== sizeBytes) throw new StoredFileMismatch();
        const bytes = Buffer.alloc(sizeBytes);
        let offset = 0;
        for await (const chunk of addAbortSignal(signal, body) as AsyncIterable<Buffer>) {
          if (offset + chunk.length > sizeBytes) throw new StoredFileMismatch();
          offset += chunk.copy(bytes, offset);
        }
        if (offset !== sizeBytes) throw new StoredFileMismatch();
        return bytes;
      } finally {
        body.destroy();
      }
    },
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
    signedDownload(key: string, filename: string, seconds: number) {
      return getSignedUrl(client, new GetObjectCommand({
        Bucket: S3_BUCKET,
        Key: key,
        ResponseContentDisposition: downloadDisposition(filename),
        ResponseContentType: "application/octet-stream",
        ResponseCacheControl: "private, no-store",
      }), { expiresIn: seconds });
    },
    async putArchive(key: string, body: Readable, signal: AbortSignal) {
      signal.throwIfAborted();
      const abortController = new AbortController();
      const abort = () => abortController.abort(signal.reason);
      signal.addEventListener("abort", abort, { once: true });
      try {
        await new Upload({
          client, abortController, queueSize: 1, partSize: 8 * 1024 * 1024,
          params: {
            Bucket: S3_BUCKET, Key: key, Body: body, ContentType: "application/zip",
            ContentDisposition: downloadDisposition("lifeinbox-export.zip"), CacheControl: "private, no-store",
          },
        }).done();
      } finally {
        signal.removeEventListener("abort", abort);
      }
    },
    async remove(key: string) {
      if (key.startsWith("exports/")) {
        const signal = AbortSignal.timeout(15_000);
        const uploads = await archiveUploads(key, signal);
        for (const { UploadId } of uploads) {
          if (!UploadId) throw new Error("Multipart upload ID unavailable");
          try {
            await client.send(new AbortMultipartUploadCommand({ Bucket: S3_BUCKET, Key: key, UploadId }), { abortSignal: signal });
          } catch (error) {
            if (!(error instanceof Error) || error.name !== "NoSuchUpload") throw error;
          }
        }
        if (uploads.length && (await archiveUploads(key, signal)).length) {
          throw new Error("Multipart archive upload still exists after abort");
        }
      }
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
