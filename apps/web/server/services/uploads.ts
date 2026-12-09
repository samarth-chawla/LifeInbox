import "server-only";
import { retryFileJob } from "../db/processing-jobs.ts";
import { randomUUID } from "node:crypto";
import { createItem } from "../db/items";
import { getPool } from "../db/pool";
import { withTransaction, type DatabaseQuery } from "../db/transaction";
import { insertReservation, listSavedFiles, readReservation, readSavedFile, reservationColumns } from "../db/uploads";
import { createUploadStorage } from "../uploads/storage";
import { matchesFileSignature, validateUpload } from "../uploads/validation";
import { withTrialCreation } from "./trials";

type Upload = NonNullable<ReturnType<typeof validateUpload>>;
type Reservation = NonNullable<Awaited<ReturnType<typeof readReservation>>>;
type Storage = Pick<ReturnType<typeof createUploadStorage>, "put">;

export function uploadError(code: string, status: number) {
  return { code, status } as const;
}

function quotaError(error: unknown) {
  if (error && typeof error === "object" && "constraint" in error) {
    if (error.constraint === "storage_usage_trial_active") return uploadError("TRIAL_ENDED", 403);
    if (error.constraint === "storage_usage_trial_allowance") return uploadError("UPLOAD_CAPACITY_EXCEEDED", 409);
  }
  throw error;
}

export async function reserveUpload(ownerId: string, file: Upload) {
  const pool = getPool();
  try {
    const result = await withTrialCreation(pool, ownerId, async (db, trial) => {
      if (file.sizeBytes > trial.allowanceBytes - trial.confirmedBytes - trial.reservedBytes) {
        return uploadError("UPLOAD_CAPACITY_EXCEEDED", 409);
      }
      const { rowCount } = await db.query(
        "SELECT 1 FROM lifeinbox.upload_reservations WHERE owner_id = $1 AND state <> 'complete' LIMIT 8",
        [ownerId],
      );
      if (rowCount === 8) return uploadError("TOO_MANY_UPLOADS", 429);
      const id = randomUUID();
      await db.query("UPDATE lifeinbox.storage_usage SET reserved_bytes = reserved_bytes + $2 WHERE owner_id = $1",
        [ownerId, file.sizeBytes]);
      await insertReservation(db, ownerId, id, file);
      return { id, status: 201 } as const;
    });
    return result.allowed ? result.value : uploadError(result.reason, 403);
  } catch (error) {
    return quotaError(error);
  }
}

export function getUpload(ownerId: string, id: string) {
  return readReservation(getPool(), ownerId, id);
}

export function getFile(ownerId: string, id: string) {
  return readSavedFile(getPool(), ownerId, id);
}

export function retryFile(ownerId: string, id: string) {
  return withTransaction(getPool(), async (db) => {
    const owner = await db.query("SELECT 1 FROM lifeinbox.owners WHERE id = $1 AND active FOR UPDATE", [ownerId]);
    if (!owner.rowCount) return uploadError("ACCOUNT_UNAVAILABLE", 403);
    if (!await readSavedFile(db, ownerId, id)) return uploadError("ITEM_NOT_FOUND", 404);
    if (!await retryFileJob(db, ownerId, id)) return uploadError("RETRY_UNAVAILABLE", 409);
    return { item: await readSavedFile(db, ownerId, id), status: 202 } as const;
  });
}

export async function getFiles(ownerId: string, page: number) {
  const rows = await listSavedFiles(getPool(), ownerId, 21, (page - 1) * 20);
  return { items: rows.slice(0, 20), page, hasMore: rows.length > 20 };
}

export async function abandonUpload(ownerId: string, id: string) {
  await getPool().query(
    `UPDATE lifeinbox.upload_reservations SET state = 'cleanup', cleanup_after = clock_timestamp()
     WHERE owner_id = $1 AND id = $2 AND state IN ('reserved', 'stored') AND cleanup_token IS NULL`,
    [ownerId, id],
  );
}

export async function beginUpload(ownerId: string, id: string) {
  const claimed = await withTrialCreation(getPool(), ownerId, (db) => db.query<Reservation>(
    `UPDATE lifeinbox.upload_reservations
     SET state = 'writing', cleanup_after = greatest(expires_at, clock_timestamp() + interval '2 minutes')
     WHERE owner_id = $1 AND id = $2 AND state = 'reserved' AND cleanup_token IS NULL AND expires_at > clock_timestamp()
     RETURNING ${reservationColumns}`,
    [ownerId, id],
  ));
  if (!claimed.allowed) {
    if (claimed.reason === "TRIAL_ENDED") await abandonUpload(ownerId, id);
    return uploadError(claimed.reason, 403);
  }
  const [reservation] = claimed.value.rows;
  return reservation ? { reservation } : uploadError("UPLOAD_NOT_AVAILABLE", 409);
}

function markUploadWriteFailed(db: DatabaseQuery, ownerId: string, id: string, objectMayExist: boolean) {
  return db.query(
    `UPDATE lifeinbox.upload_reservations
     SET state = 'cleanup', cleanup_after = CASE WHEN $3 THEN cleanup_after ELSE clock_timestamp() END
     WHERE owner_id = $1 AND id = $2 AND state = 'writing' AND cleanup_token IS NULL`,
    [ownerId, id, objectMayExist],
  );
}

export async function failUploadWrite(ownerId: string, id: string, objectMayExist: boolean) {
  await markUploadWriteFailed(getPool(), ownerId, id, objectMayExist);
}

export async function storeUpload(ownerId: string, reservation: Reservation, bytes: Buffer, storage: Storage) {
  if (bytes.length !== reservation.sizeBytes || !await matchesFileSignature(bytes, reservation.mime)) {
    await failUploadWrite(ownerId, reservation.id, false);
    return uploadError("INVALID_FILE_CONTENT", 400);
  }
  return withTransaction(getPool(), async (db) => {
    // The owner lock prevents account deletion from overtaking a dispatched write.
    const owner = await db.query("SELECT 1 FROM lifeinbox.owners WHERE id = $1 AND active FOR UPDATE", [ownerId]);
    if (!owner.rowCount) return uploadError("ACCOUNT_UNAVAILABLE", 403);
    const pending = await db.query(
      `SELECT 1 FROM lifeinbox.upload_reservations WHERE owner_id = $1 AND id = $2 AND state = 'writing'
        AND cleanup_token IS NULL AND expires_at > clock_timestamp() FOR UPDATE`, [ownerId, reservation.id],
    );
    if (!pending.rowCount) return uploadError("UPLOAD_EXPIRED", 409);
    try {
      await storage.put(reservation.objectKey, bytes, reservation.mime);
    } catch {
      await markUploadWriteFailed(db, ownerId, reservation.id, true);
      return uploadError("UPLOAD_STORAGE_UNAVAILABLE", 503);
    }
    const stored = await db.query(
      `UPDATE lifeinbox.upload_reservations SET state = 'stored', cleanup_after = expires_at
       WHERE owner_id = $1 AND id = $2 AND expires_at > clock_timestamp()`, [ownerId, reservation.id],
    );
    if (!stored.rowCount) await markUploadWriteFailed(db, ownerId, reservation.id, false);
    return stored.rowCount ? { status: 204 } : uploadError("UPLOAD_EXPIRED", 409);
  });
}

export async function completeUpload(ownerId: string, id: string) {
  const pool = getPool();
  const existing = await readSavedFile(pool, ownerId, id);
  if (existing) return { item: existing, status: 200 } as const;
  if (!await readReservation(pool, ownerId, id)) return uploadError("UPLOAD_NOT_FOUND", 404);
  let result;
  try {
    result = await withTrialCreation(pool, ownerId, async (db) => {
      const file = await readReservation(db, ownerId, id);
      if (!file) return uploadError("UPLOAD_NOT_FOUND", 404);
      if (file.state === "complete") return { item: await readSavedFile(db, ownerId, id), status: 200 } as const;
      if (file.state !== "stored" || file.expired) return uploadError("UPLOAD_NOT_AVAILABLE", 409);
      const marked = await db.query(
        `UPDATE lifeinbox.upload_reservations SET state = 'complete'
         WHERE owner_id = $1 AND id = $2 AND state = 'stored' AND cleanup_token IS NULL AND expires_at > clock_timestamp()`,
        [ownerId, id],
      );
      if (!marked.rowCount) return uploadError("UPLOAD_NOT_AVAILABLE", 409);
      const item = await createItem(db, ownerId, { kind: file.kind, title: file.title }, id);
      await db.query("INSERT INTO lifeinbox.files (owner_id, item_id) VALUES ($1, $2)", [ownerId, id]);
      await db.query(
        `INSERT INTO lifeinbox.processing_jobs (owner_id, item_id, kind, source_revision)
         VALUES ($1, $2, 'file_extract', $3)`,
        [ownerId, id, item.sourceRevision],
      );
      await db.query(
        `UPDATE lifeinbox.storage_usage SET reserved_bytes = reserved_bytes - $2, confirmed_bytes = confirmed_bytes + $2
         WHERE owner_id = $1`,
        [ownerId, file.sizeBytes],
      );
      return { item: await readSavedFile(db, ownerId, id), status: 201 } as const;
    });
  } catch (error) {
    const failure = quotaError(error);
    if (failure.code === "TRIAL_ENDED") await abandonUpload(ownerId, id);
    return failure;
  }
  if (result.allowed) return result.value;
  if (result.reason === "TRIAL_ENDED") {
    const finalized = await readSavedFile(pool, ownerId, id);
    if (finalized) return { item: finalized, status: 200 } as const;
    await abandonUpload(ownerId, id);
  }
  return uploadError(result.reason, 403);
}

export function deleteUpload(ownerId: string, id: string) {
  return withTransaction(getPool(), async (db) => {
    const owner = await db.query("SELECT 1 FROM lifeinbox.owners WHERE id = $1 AND active FOR UPDATE", [ownerId]);
    if (!owner.rowCount) return uploadError("ACCOUNT_UNAVAILABLE", 403);
    const marked = await db.query(
      `UPDATE lifeinbox.upload_reservations SET state = 'deleting', cleanup_after = clock_timestamp()
       WHERE owner_id = $1 AND id = $2 AND state = 'complete'`,
      [ownerId, id],
    );
    if (!marked.rowCount) {
      const pending = await readReservation(db, ownerId, id);
      return pending?.state === "deleting" ? { status: 202 } : uploadError("ITEM_NOT_FOUND", 404);
    }
    await db.query("DELETE FROM lifeinbox.items WHERE owner_id = $1 AND id = $2", [ownerId, id]);
    return { status: 202 };
  });
}
