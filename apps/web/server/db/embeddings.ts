import "server-only";
import type { Pool } from "pg";
import { embeddingModelKey, serializeEmbedding } from "../embeddings/model.ts";
import { withTransaction, type DatabaseQuery } from "./transaction.ts";

type ClaimedEmbeddingJob = {
  ownerId: string;
  itemId: string;
  sourceRevision: number;
  attempt: number;
  leaseToken: string;
  sourceText: string;
};

type EmbeddedChunk = { text: string; values: number[] };

export async function readSemanticEnabled(db: DatabaseQuery, ownerId: string) {
  const { rows: [owner] } = await db.query<{ enabled: boolean }>(
    `SELECT coalesce(s.semantic_search_enabled, false) AS enabled
       FROM lifeinbox.owners o LEFT JOIN lifeinbox.owner_settings s ON s.owner_id = o.id
      WHERE o.id = $1 AND o.active`, [ownerId],
  );
  return owner?.enabled ?? false;
}

export async function readSemanticStatus(db: DatabaseQuery, ownerId: string) {
  const enabled = await readSemanticEnabled(db, ownerId);
  if (!enabled) return { enabled, indexed: 0, pending: 0, failed: 0 };
  const { rows: [counts] } = await db.query<{ indexed: number; pending: number; failed: number }>(
    `SELECT count(*) FILTER (WHERE j.status = 'succeeded')::integer AS indexed,
            count(*) FILTER (WHERE j.status IS NULL OR j.status IN ('queued','running'))::integer AS pending,
            count(*) FILTER (WHERE j.status = 'failed')::integer AS failed
       FROM lifeinbox.embedding_sources i
       LEFT JOIN lifeinbox.embedding_jobs j ON j.owner_id = i.owner_id AND j.item_id = i.id
         AND j.source_revision = i.source_revision AND j.model_key = $2
      WHERE i.owner_id = $1`, [ownerId, embeddingModelKey],
  );
  return { enabled, ...counts };
}

export function setSemanticEnabled(pool: Pool, ownerId: string, enabled: boolean) {
  return withTransaction(pool, async (db) => {
    const owner = await db.query("SELECT 1 FROM lifeinbox.owners WHERE id = $1 AND active FOR UPDATE", [ownerId]);
    if (!owner.rowCount) return false;
    await db.query(
      `INSERT INTO lifeinbox.owner_settings (owner_id, semantic_search_enabled) VALUES ($1, $2)
       ON CONFLICT (owner_id) DO UPDATE SET semantic_search_enabled = EXCLUDED.semantic_search_enabled`, [ownerId, enabled],
    );
    if (!enabled) await db.query("DELETE FROM lifeinbox.embedding_jobs WHERE owner_id = $1", [ownerId]);
    return true;
  });
}

export async function enqueueEmbeddingBatch(db: DatabaseQuery) {
  await db.query(
    `INSERT INTO lifeinbox.embedding_jobs (owner_id, item_id, model_key, source_revision)
     SELECT i.owner_id, i.id, $1, i.source_revision
       FROM lifeinbox.embedding_sources i
       JOIN lifeinbox.owners o ON o.id = i.owner_id AND o.active
       JOIN lifeinbox.owner_settings s ON s.owner_id = o.id AND s.semantic_search_enabled
       LEFT JOIN lifeinbox.embedding_jobs j ON j.owner_id = i.owner_id AND j.item_id = i.id AND j.model_key = $1
         AND j.source_revision = i.source_revision
      WHERE j.item_id IS NULL ORDER BY i.owner_id, i.id LIMIT 32 FOR SHARE OF s SKIP LOCKED
     ON CONFLICT (owner_id, item_id, model_key) DO UPDATE
       SET source_revision = EXCLUDED.source_revision, status = 'queued', attempt = 0,
           available_at = clock_timestamp(), lease_token = NULL, lease_expires_at = NULL
       WHERE lifeinbox.embedding_jobs.source_revision < EXCLUDED.source_revision`, [embeddingModelKey],
  );
}

export async function claimEmbeddingJob(db: DatabaseQuery) {
  const { rows: [job] } = await db.query<ClaimedEmbeddingJob>(
    `WITH exhausted AS (
       SELECT owner_id, item_id FROM lifeinbox.embedding_jobs
        WHERE model_key = $1 AND status = 'running' AND lease_expires_at <= clock_timestamp() AND attempt = 3
        ORDER BY lease_expires_at LIMIT 20 FOR UPDATE SKIP LOCKED
     ), reaped AS (
       UPDATE lifeinbox.embedding_jobs j SET status = 'failed', lease_token = NULL, lease_expires_at = NULL
       FROM exhausted e WHERE j.owner_id = e.owner_id AND j.item_id = e.item_id AND j.model_key = $1
     ), ready AS (
       SELECT j.owner_id, j.item_id, i.source_text
         FROM lifeinbox.embedding_jobs j
         JOIN lifeinbox.embedding_sources i ON i.owner_id = j.owner_id AND i.id = j.item_id AND i.source_revision = j.source_revision
         JOIN lifeinbox.owners o ON o.id = j.owner_id AND o.active
         JOIN lifeinbox.owner_settings s ON s.owner_id = o.id AND s.semantic_search_enabled
        WHERE j.model_key = $1 AND j.attempt < 3 AND
          ((j.status = 'queued' AND j.available_at <= clock_timestamp()) OR
           (j.status = 'running' AND j.lease_expires_at <= clock_timestamp()))
        ORDER BY j.available_at, j.owner_id, j.item_id LIMIT 1 FOR UPDATE OF j SKIP LOCKED
     )
     UPDATE lifeinbox.embedding_jobs j SET status = 'running', attempt = j.attempt + 1,
            lease_token = gen_random_uuid(), lease_expires_at = clock_timestamp() + interval '5 minutes'
     FROM ready r WHERE r.owner_id = j.owner_id AND r.item_id = j.item_id AND j.model_key = $1
     RETURNING j.owner_id AS "ownerId", j.item_id AS "itemId", j.source_revision AS "sourceRevision",
               j.attempt, j.lease_token AS "leaseToken", left(r.source_text, 48000) AS "sourceText"`, [embeddingModelKey],
  );
  return job ?? null;
}

export function finishEmbeddingJob(pool: Pool, job: ClaimedEmbeddingJob, chunks: EmbeddedChunk[] | null) {
  const vectors = chunks?.map((chunk) => serializeEmbedding(chunk.values));
  return withTransaction(pool, async (db) => {
    const owner = await db.query("SELECT 1 FROM lifeinbox.owners WHERE id = $1 AND active FOR UPDATE", [job.ownerId]);
    if (!owner.rowCount || !await readSemanticEnabled(db, job.ownerId)) return false;
    const source = await db.query(
      `SELECT 1 FROM lifeinbox.items item
       WHERE item.owner_id = $1 AND item.id = $2 AND item.source_revision = $3 AND EXISTS (
         SELECT 1 FROM lifeinbox.embedding_sources s WHERE s.owner_id = item.owner_id AND s.id = item.id
       ) FOR UPDATE`, [job.ownerId, job.itemId, job.sourceRevision],
    );
    if (!source.rowCount) return false;
    const status = chunks ? "succeeded" : job.attempt < 3 ? "queued" : "failed";
    const finished = await db.query(
      `UPDATE lifeinbox.embedding_jobs SET status = $6, lease_token = NULL, lease_expires_at = NULL,
              available_at = clock_timestamp() + $7::integer * interval '1 second'
        WHERE owner_id = $1 AND item_id = $2 AND model_key = $3 AND source_revision = $4
          AND lease_token = $5 AND status = 'running' AND lease_expires_at > clock_timestamp()`,
      [job.ownerId, job.itemId, embeddingModelKey, job.sourceRevision, job.leaseToken, status, job.attempt * 15],
    );
    if (!finished.rowCount) return false;
    if (chunks) {
      await db.query("DELETE FROM lifeinbox.embedding_chunks WHERE owner_id = $1 AND item_id = $2 AND model_key = $3",
        [job.ownerId, job.itemId, embeddingModelKey]);
      await db.query(
        `INSERT INTO lifeinbox.embedding_chunks (owner_id, item_id, model_key, ordinal, chunk_text, embedding)
         SELECT $1, $2, $3, ordinal - 1, body, value::vector
         FROM unnest($4::text[], $5::text[]) WITH ORDINALITY AS input(body, value, ordinal)`,
        [job.ownerId, job.itemId, embeddingModelKey, chunks.map((chunk) => chunk.text), vectors],
      );
    }
    return true;
  });
}
