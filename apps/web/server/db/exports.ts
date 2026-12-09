import "server-only";
import type { Pool } from "pg";
import type { AccountExport } from "../../lib/exports.ts";
import { withTransaction, type DatabaseQuery } from "./transaction.ts";

type ExportRow = Omit<AccountExport, "createdAt" | "snapshotAt" | "expiresAt"> & {
  createdAt: Date; snapshotAt: Date | null; expiresAt: Date | null;
};

export type ExportJob = { ownerId: string; id: string; token: string; attempt: number; objectKey: string };
type CleanupJob = Pick<ExportJob, "ownerId" | "id" | "objectKey">;

const publicExport = `id, CASE WHEN status = 'ready' AND expires_at <= clock_timestamp() THEN 'expired' ELSE status END AS status,
  created_at AS "createdAt", snapshot_at AS "snapshotAt", expires_at AS "expiresAt", error_code AS "errorCode"`;

function serialize(row: ExportRow): AccountExport {
  return { ...row, createdAt: row.createdAt.toISOString(), snapshotAt: row.snapshotAt?.toISOString() ?? null,
    expiresAt: row.expiresAt?.toISOString() ?? null };
}

export async function readLatestExport(db: DatabaseQuery, ownerId: string) {
  const { rows: [row] } = await db.query<ExportRow>(
    `SELECT ${publicExport} FROM lifeinbox.account_exports WHERE owner_id = $1 ORDER BY created_at DESC, id DESC LIMIT 1`, [ownerId],
  );
  return row ? serialize(row) : null;
}

export async function readExport(db: DatabaseQuery, ownerId: string, id: string) {
  const { rows: [row] } = await db.query<ExportRow>(
    `SELECT ${publicExport} FROM lifeinbox.account_exports WHERE owner_id = $1 AND id = $2`, [ownerId, id],
  );
  return row ? serialize(row) : null;
}

// Called with the active owner's row locked to serialize requests, including the rolling rate limit.
export async function enqueueExport(db: DatabaseQuery, ownerId: string) {
  const current = await readLatestExport(db, ownerId);
  if (current && ["queued", "running", "ready"].includes(current.status)) return current;
  const { rows: [row] } = await db.query<ExportRow>(
    `INSERT INTO lifeinbox.account_exports (owner_id)
     SELECT $1 WHERE (SELECT count(*) FROM lifeinbox.account_exports
       WHERE owner_id = $1 AND created_at > clock_timestamp() - interval '24 hours') < 3
     RETURNING ${publicExport}`, [ownerId],
  );
  return row ? serialize(row) : null;
}

export async function readExportObject(db: DatabaseQuery, ownerId: string, id: string) {
  const { rows: [row] } = await db.query<{ objectKey: string | null; status: AccountExport["status"]; remaining: number | null }>(
    `SELECT object_key AS "objectKey", status, floor(extract(epoch FROM (expires_at - clock_timestamp())))::integer AS remaining
     FROM lifeinbox.account_exports WHERE owner_id = $1 AND id = $2`, [ownerId, id],
  );
  return row ?? null;
}

export async function lockActiveOwner(db: DatabaseQuery, ownerId: string) {
  const { rowCount } = await db.query("SELECT 1 FROM lifeinbox.owners WHERE id = $1 AND active FOR UPDATE", [ownerId]);
  return Boolean(rowCount);
}

export function claimExport(pool: Pool) {
  return withTransaction(pool, async (db) => {
    const { rows: [job] } = await db.query<Omit<ExportJob, "objectKey">>(
      `WITH exhausted AS (
         SELECT owner_id, id FROM lifeinbox.account_exports
         WHERE status = 'running' AND lease_expires_at <= clock_timestamp() AND attempt = 3
         LIMIT 20 FOR UPDATE SKIP LOCKED
       ), reaped AS (
         UPDATE lifeinbox.account_exports e SET status = 'failed', error_code = 'EXPORT_INTERRUPTED',
           lease_token = NULL, lease_expires_at = NULL
         FROM exhausted x WHERE e.owner_id = x.owner_id AND e.id = x.id
       ), next AS (
         SELECT e.owner_id, e.id FROM lifeinbox.account_exports e JOIN lifeinbox.owners o ON o.id = e.owner_id AND o.active
         WHERE e.attempt < 3 AND ((e.status = 'queued' AND e.available_at <= clock_timestamp())
           OR (e.status = 'running' AND e.lease_expires_at <= clock_timestamp()))
         ORDER BY e.available_at, e.created_at LIMIT 1 FOR UPDATE OF e, o SKIP LOCKED
       )
       UPDATE lifeinbox.account_exports e SET status = 'running', attempt = e.attempt + 1,
         lease_token = gen_random_uuid(), lease_expires_at = clock_timestamp() + interval '10 minutes', error_code = NULL
       FROM next n WHERE e.owner_id = n.owner_id AND e.id = n.id
       RETURNING e.owner_id AS "ownerId", e.id, e.lease_token AS token, e.attempt`,
    );
    if (!job) return null;
    const objectKey = `exports/${job.ownerId}/${job.id}/${job.token}.zip`;
    await db.query(
      `INSERT INTO lifeinbox.export_objects (object_key, owner_id, export_id, cleanup_after)
       VALUES ($1, $2, $3, clock_timestamp() + interval '15 minutes')`, [objectKey, job.ownerId, job.id],
    );
    return { ...job, objectKey };
  });
}

const exportLease = `owner_id = $1 AND id = $2 AND lease_token = $3 AND status = 'running' AND lease_expires_at > clock_timestamp()`;

export async function hasExportLease(db: DatabaseQuery, job: ExportJob) {
  const { rowCount } = await db.query(
    `SELECT 1 FROM lifeinbox.account_exports e WHERE ${exportLease}
      AND EXISTS (SELECT 1 FROM lifeinbox.owners o WHERE o.id = e.owner_id AND o.active)`, [job.ownerId, job.id, job.token],
  );
  return Boolean(rowCount);
}

export function finishExport(pool: Pool, job: ExportJob, result: { snapshotAt: Date } | { errorCode: string }) {
  return withTransaction(pool, async (db) => {
    if (!await lockActiveOwner(db, job.ownerId)) return false;
    const ready = "snapshotAt" in result;
    const status = ready ? "ready" : job.attempt < 3 ? "queued" : "failed";
    const { rows: [saved] } = await db.query<{ expiresAt: Date | null }>(
      `UPDATE lifeinbox.account_exports SET status = $4, lease_token = NULL, lease_expires_at = NULL,
         available_at = clock_timestamp() + ($5::integer * interval '30 seconds'),
         snapshot_at = $6, object_key = $7, error_code = $8,
         expires_at = CASE WHEN $4 = 'ready' THEN clock_timestamp() + interval '24 hours' END
       WHERE ${exportLease} RETURNING expires_at AS "expiresAt"`,
      [job.ownerId, job.id, job.token, status, job.attempt, ready ? result.snapshotAt : null,
        ready ? job.objectKey : null, ready ? null : result.errorCode],
    );
    if (saved?.expiresAt) {
      const { rowCount } = await db.query(
        `UPDATE lifeinbox.export_objects SET cleanup_after = $4 WHERE object_key = $1 AND owner_id = $2 AND export_id = $3`,
        [job.objectKey, job.ownerId, job.id, saved.expiresAt],
      );
      if (!rowCount) throw new Error("Export object record is missing");
    }
    return Boolean(saved);
  });
}

export async function claimExportCleanup(db: DatabaseQuery) {
  const { rows: [job] } = await db.query<CleanupJob>(
    `WITH next AS (
       SELECT object_key FROM lifeinbox.export_objects WHERE cleanup_after <= clock_timestamp()
       ORDER BY cleanup_after LIMIT 1 FOR UPDATE SKIP LOCKED
     )
     UPDATE lifeinbox.export_objects o SET cleanup_after = clock_timestamp() + interval '2 minutes'
     FROM next n WHERE o.object_key = n.object_key
     RETURNING o.object_key AS "objectKey", o.owner_id AS "ownerId", o.export_id AS id`,
  );
  return job ?? null;
}

export function finishExportCleanup(pool: Pool, job: CleanupJob) {
  return withTransaction(pool, async (db) => {
    await db.query(
      `UPDATE lifeinbox.account_exports SET status = 'expired', object_key = NULL
       WHERE owner_id = $1 AND id = $2 AND status = 'ready' AND object_key = $3 AND expires_at <= clock_timestamp()`,
      [job.ownerId, job.id, job.objectKey],
    );
    await db.query("DELETE FROM lifeinbox.export_objects WHERE owner_id = $1 AND export_id = $2 AND object_key = $3",
      [job.ownerId, job.id, job.objectKey]);
  });
}
