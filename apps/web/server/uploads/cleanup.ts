import "server-only";
import type { Pool } from "pg";
import { withTransaction } from "../db/transaction.ts";

type Cleanup = { ownerId: string; id: string; objectKey: string; token: string };

export async function reconcileUpload(pool: Pool, remove: (key: string) => Promise<void>) {
  const { rows: [upload] } = await pool.query<Cleanup>(
    `WITH candidate AS (
       SELECT owner_id, id FROM lifeinbox.upload_reservations
       WHERE state <> 'complete' AND cleanup_after <= clock_timestamp()
       ORDER BY cleanup_after LIMIT 1 FOR UPDATE SKIP LOCKED
     )
     UPDATE lifeinbox.upload_reservations r
     SET state = CASE WHEN r.state = 'deleting' THEN 'deleting' ELSE 'cleanup' END,
         cleanup_token = gen_random_uuid(), cleanup_after = clock_timestamp() + interval '2 minutes'
     FROM candidate c WHERE r.owner_id = c.owner_id AND r.id = c.id
     RETURNING r.owner_id AS "ownerId", r.id, r.object_key AS "objectKey", r.cleanup_token AS token`,
  );
  if (!upload) return false;

  await remove(upload.objectKey);
  await withTransaction(pool, async (db) => {
    await db.query("SELECT 1 FROM lifeinbox.owners WHERE id = $1 FOR UPDATE", [upload.ownerId]);
    const { rows: [deleted] } = await db.query<{ size_bytes: number; state: "deleting" | "cleanup" }>(
      `DELETE FROM lifeinbox.upload_reservations WHERE owner_id = $1 AND id = $2 AND cleanup_token = $3
       RETURNING size_bytes, state`,
      [upload.ownerId, upload.id, upload.token],
    );
    if (!deleted) return;
    await db.query(
      `UPDATE lifeinbox.storage_usage
       SET confirmed_bytes = confirmed_bytes - CASE WHEN $3 THEN $2::bigint ELSE 0 END,
           reserved_bytes = reserved_bytes - CASE WHEN $3 THEN 0 ELSE $2::bigint END
       WHERE owner_id = $1`,
      [upload.ownerId, deleted.size_bytes, deleted.state === "deleting"],
    );
  });
  return true;
}
