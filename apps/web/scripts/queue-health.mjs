import { Pool } from "pg";

if (!process.env.DATABASE_URL) throw new Error("Set DATABASE_URL to inspect queue health");
const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 1, connectionTimeoutMillis: 5000, statement_timeout: 10000 });

try {
  const { rows } = await pool.query(`
    WITH queues(name) AS (VALUES ('url extraction'), ('file extraction'), ('embeddings'),
      ('AI metadata'), ('account exports'), ('account deletion'), ('upload cleanup'), ('export cleanup')),
    jobs(queue, status, available_at, lease_expires_at) AS (
      SELECT CASE j.kind WHEN 'url_extract' THEN 'url extraction' ELSE 'file extraction' END,
        j.status, j.available_at, j.lease_expires_at
      FROM lifeinbox.processing_jobs j JOIN lifeinbox.owners o ON o.id = j.owner_id AND o.active
      UNION ALL
      SELECT 'embeddings', j.status, j.available_at, j.lease_expires_at
      FROM lifeinbox.embedding_jobs j JOIN lifeinbox.owners o ON o.id = j.owner_id AND o.active
      UNION ALL
      SELECT 'AI metadata', j.status, j.available_at, j.lease_expires_at
      FROM lifeinbox.ai_metadata_jobs j JOIN lifeinbox.owners o ON o.id = j.owner_id AND o.active
      UNION ALL
      SELECT 'account exports', j.status, j.available_at, j.lease_expires_at
      FROM lifeinbox.account_exports j JOIN lifeinbox.owners o ON o.id = j.owner_id AND o.active
      UNION ALL
      SELECT 'account deletion', status, available_at, lease_expires_at FROM lifeinbox.account_deletions
      UNION ALL
      SELECT 'upload cleanup', 'queued', cleanup_after, NULL FROM lifeinbox.upload_reservations WHERE state <> 'complete'
      UNION ALL
      SELECT 'export cleanup', 'queued', cleanup_after, NULL FROM lifeinbox.export_objects
    )
    SELECT q.name AS queue,
      count(*) FILTER (WHERE j.status = 'queued' AND j.available_at <= statement_timestamp())::integer AS due,
      count(*) FILTER (WHERE j.status = 'running')::integer AS running,
      count(*) FILTER (WHERE j.status = 'running' AND j.lease_expires_at <= statement_timestamp())::integer AS "expiredLeases",
      count(*) FILTER (WHERE j.status = 'failed')::integer AS failed,
      floor(extract(epoch FROM (statement_timestamp() - min(j.available_at) FILTER (
        WHERE j.status = 'queued' AND j.available_at <= statement_timestamp()))))::integer AS "oldestDueSeconds"
    FROM queues q LEFT JOIN jobs j ON j.queue = q.name GROUP BY q.name ORDER BY q.name
  `);
  console.log(JSON.stringify(rows, null, 2));
} catch (error) {
  const code = typeof error?.code === "string" && /^[A-Z0-9]{5}$/.test(error.code) ? ` (${error.code})` : "";
  console.error(`LifeInbox queue health query failed${code}`);
  process.exitCode = 1;
} finally {
  await pool.end();
}
