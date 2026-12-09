import "server-only";
import type { Pool } from "pg";
import { withTransaction, type DatabaseQuery } from "./transaction.ts";

type DeletionJob = { ownerId: string; token: string; failures: number };

export async function countDeletionAttempt(db: DatabaseQuery, ownerId: string) {
  const { rowCount } = await db.query(
    `INSERT INTO lifeinbox.account_deletion_limits (owner_id)
     SELECT id FROM lifeinbox.owners WHERE id = $1 AND active
     ON CONFLICT (owner_id) DO UPDATE SET
       attempts = CASE WHEN lifeinbox.account_deletion_limits.window_start <= clock_timestamp() - interval '15 minutes'
                       THEN 1 ELSE lifeinbox.account_deletion_limits.attempts + 1 END,
       window_start = CASE WHEN lifeinbox.account_deletion_limits.window_start <= clock_timestamp() - interval '15 minutes'
                           THEN clock_timestamp() ELSE lifeinbox.account_deletion_limits.window_start END
     WHERE lifeinbox.account_deletion_limits.attempts < 5
        OR lifeinbox.account_deletion_limits.window_start <= clock_timestamp() - interval '15 minutes'`, [ownerId],
  );
  return Boolean(rowCount);
}

export function enqueueAccountDeletion(pool: Pool, ownerId: string) {
  return withTransaction(pool, async (db) => {
    const blocked = await db.query("UPDATE lifeinbox.owners SET active = false WHERE id = $1 AND active", [ownerId]);
    if (!blocked.rowCount) return false;
    await db.query(
      `DELETE FROM auth."session" s USING lifeinbox.owner_identities i
       WHERE i.owner_id = $1 AND i.provider = 'better-auth' AND i.subject = s."userId"`, [ownerId],
    );
    await db.query("INSERT INTO lifeinbox.account_deletions (owner_id) VALUES ($1)", [ownerId]);
    await db.query(
      `INSERT INTO lifeinbox.account_deletion_objects (owner_id, object_key, remove_after)
       SELECT owner_id, object_key, CASE WHEN state IN ('writing', 'cleanup')
         THEN greatest(cleanup_after, clock_timestamp()) ELSE clock_timestamp() END
       FROM lifeinbox.upload_reservations WHERE owner_id = $1
       UNION ALL
       SELECT a.owner_id, a.object_key, CASE WHEN e.object_key = a.object_key
         THEN clock_timestamp() ELSE greatest(a.cleanup_after, clock_timestamp()) END
       FROM lifeinbox.export_objects a JOIN lifeinbox.account_exports e ON e.owner_id = a.owner_id AND e.id = a.export_id
       WHERE a.owner_id = $1`, [ownerId],
    );
    return true;
  });
}

export async function claimAccountDeletion(db: DatabaseQuery) {
  const { rows: [job] } = await db.query<DeletionJob>(
    `WITH candidate AS (
       SELECT d.owner_id FROM lifeinbox.account_deletions d JOIN lifeinbox.owners o ON o.id = d.owner_id AND NOT o.active
       WHERE (d.status = 'queued' AND d.available_at <= clock_timestamp())
          OR (d.status = 'running' AND d.lease_expires_at <= clock_timestamp())
       ORDER BY d.available_at LIMIT 1 FOR UPDATE OF d SKIP LOCKED
     )
     UPDATE lifeinbox.account_deletions d SET status = 'running', lease_token = gen_random_uuid(),
       lease_expires_at = clock_timestamp() + interval '2 minutes'
     FROM candidate c WHERE d.owner_id = c.owner_id
     RETURNING d.owner_id AS "ownerId", d.lease_token AS token, d.failures`,
  );
  return job ?? null;
}

const lease = `owner_id = $1 AND lease_token = $2 AND status = 'running' AND lease_expires_at > clock_timestamp()`;

export async function nextDeletionObject(db: DatabaseQuery, job: DeletionJob) {
  const { rows: [object] } = await db.query<{ objectKey: string; dueAt: Date; due: boolean }>(
    `SELECT o.object_key AS "objectKey", o.remove_after AS "dueAt", o.remove_after <= clock_timestamp() AS due
     FROM lifeinbox.account_deletion_objects o WHERE o.owner_id = $1
       AND EXISTS (SELECT 1 FROM lifeinbox.account_deletions WHERE ${lease})
     ORDER BY o.remove_after, o.object_key LIMIT 1`, [job.ownerId, job.token],
  );
  return object ?? null;
}

export function releaseDeletion(pool: Pool, job: DeletionJob, result: { objectKey: string } | { dueAt: Date } | { failed: true }) {
  return withTransaction(pool, async (db) => {
    const failures = "failed" in result ? job.failures + 1 : 0;
    const { rowCount } = await db.query(
      `UPDATE lifeinbox.account_deletions SET status = CASE WHEN $3::integer = 5 THEN 'failed' ELSE 'queued' END,
         failures = $3, available_at = coalesce($4, clock_timestamp() + $5::integer * interval '1 second'),
         lease_token = NULL, lease_expires_at = NULL WHERE ${lease}`,
      [job.ownerId, job.token, failures, "dueAt" in result ? result.dueAt : null, failures ? 15 * 2 ** (failures - 1) : 0],
    );
    if (!rowCount) return false;
    if ("objectKey" in result) await db.query(
      "DELETE FROM lifeinbox.account_deletion_objects WHERE owner_id = $1 AND object_key = $2", [job.ownerId, result.objectKey],
    );
    return true;
  });
}

export async function deletionIdentities(db: DatabaseQuery, job: DeletionJob) {
  const { rows } = await db.query<{ subject: string }>(
    `SELECT i.subject FROM lifeinbox.owner_identities i JOIN lifeinbox.owners o ON o.id = i.owner_id AND NOT o.active
     WHERE i.owner_id = $1 AND i.provider = 'better-auth'
       AND EXISTS (SELECT 1 FROM lifeinbox.account_deletions WHERE ${lease})
       AND NOT EXISTS (SELECT 1 FROM lifeinbox.account_deletion_objects p WHERE p.owner_id = i.owner_id)`,
    [job.ownerId, job.token],
  );
  return rows;
}

export function finishAccountDeletion(pool: Pool, job: DeletionJob) {
  return withTransaction(pool, async (db) => {
    const owner = await db.query("SELECT 1 FROM lifeinbox.owners WHERE id = $1 AND NOT active FOR UPDATE", [job.ownerId]);
    if (!owner.rowCount) return false;
    const pending = await db.query(
      `SELECT 1 FROM lifeinbox.account_deletions d WHERE ${lease}
       AND NOT EXISTS (SELECT 1 FROM lifeinbox.account_deletion_objects o WHERE o.owner_id = d.owner_id)
       AND NOT EXISTS (SELECT 1 FROM lifeinbox.owner_identities i JOIN auth."user" u ON u.id = i.subject
                         WHERE i.owner_id = d.owner_id AND i.provider = 'better-auth')
       FOR UPDATE`, [job.ownerId, job.token],
    );
    if (!pending.rowCount) return false;
    // Cascades from items remove tags assignments, extraction, embeddings and metadata jobs.
    const ownerKey = [job.ownerId];
    await db.query("DELETE FROM lifeinbox.items WHERE owner_id = $1", ownerKey);
    await db.query("DELETE FROM lifeinbox.tags WHERE owner_id = $1", ownerKey);
    await db.query("DELETE FROM lifeinbox.upload_reservations WHERE owner_id = $1", ownerKey);
    await db.query("DELETE FROM lifeinbox.export_objects WHERE owner_id = $1", ownerKey);
    await db.query("DELETE FROM lifeinbox.account_exports WHERE owner_id = $1", ownerKey);
    await db.query("DELETE FROM lifeinbox.owner_identities WHERE owner_id = $1", ownerKey);
    await db.query("DELETE FROM lifeinbox.account_deletions WHERE owner_id = $1", ownerKey);
    await db.query("DELETE FROM lifeinbox.owners WHERE id = $1", ownerKey);
    return true;
  });
}

export function retryFailedDeletions(db: DatabaseQuery) {
  return db.query(
    `UPDATE lifeinbox.account_deletions SET status = 'queued', failures = 0, available_at = clock_timestamp()
     WHERE status = 'failed'`,
  );
}
