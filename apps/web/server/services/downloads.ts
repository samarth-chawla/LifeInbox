import "server-only";
import { lockActiveOwner, readExportObject } from "../db/exports.ts";
import { getPool } from "../db/pool.ts";
import { withTransaction } from "../db/transaction.ts";
import { readOriginalDownload } from "../db/uploads.ts";
import { createUploadStorage } from "../uploads/storage.ts";

const downloadLifetimeSeconds = 60;

async function signDownload(objectKey: string, filename: string, seconds: number) {
  const storage = createUploadStorage();
  try { return await storage.signedDownload(objectKey, filename, seconds); }
  finally { storage.close(); }
}

export function getOriginalDownload(ownerId: string, id: string) {
  return withTransaction(getPool(), async (db) => {
    if (!await lockActiveOwner(db, ownerId)) return null;
    const file = await readOriginalDownload(db, ownerId, id);
    return file ? signDownload(file.objectKey, file.filename, downloadLifetimeSeconds) : null;
  });
}

export function getExportDownload(ownerId: string, id: string) {
  return withTransaction<{ url: string } | { code: string; status: number }>(getPool(), async (db) => {
    if (!await lockActiveOwner(db, ownerId)) return { code: "EXPORT_NOT_FOUND", status: 404 } as const;
    const archive = await readExportObject(db, ownerId, id);
    if (!archive) return { code: "EXPORT_NOT_FOUND", status: 404 } as const;
    if (archive.status === "expired" || (archive.remaining !== null && archive.remaining <= 1)) {
      return { code: "EXPORT_EXPIRED", status: 410 } as const;
    }
    if (archive.status !== "ready" || !archive.objectKey || archive.remaining === null) {
      return { code: "EXPORT_NOT_READY", status: 409 } as const;
    }
    const url = await signDownload(archive.objectKey, "lifeinbox-export.zip", Math.min(downloadLifetimeSeconds, archive.remaining - 1));
    return { url } as const;
  });
}
