import "server-only";
import type { Pool } from "pg";
import type { MetadataApproval, MetadataProvider, MetadataReview } from "../../lib/ai-metadata.ts";
import type { MetadataTarget } from "../metadata/config.ts";
import type { MetadataOutput } from "../metadata/provider.ts";
import { withTransaction, type DatabaseQuery } from "./transaction.ts";

type MetadataJob = { ownerId: string; itemId: string; requestId: string; leaseToken: string; attempt: number; provider: MetadataProvider };

export async function readAiMetadataConsent(db: DatabaseQuery, ownerId: string) {
  const { rows: [settings] } = await db.query<{ provider: MetadataProvider | null }>(
    `SELECT s.ai_metadata_consent_provider AS provider
     FROM lifeinbox.owner_settings s JOIN lifeinbox.owners o ON o.id = s.owner_id AND o.active
     WHERE s.owner_id = $1 AND s.external_ai_enabled AND s.ai_metadata_consent_at IS NOT NULL`, [ownerId],
  );
  return settings?.provider ?? null;
}

export function writeAiMetadataConsent(pool: Pool, ownerId: string, provider: MetadataProvider | null) {
  return withTransaction(pool, async (db) => {
    const owner = await db.query("SELECT 1 FROM lifeinbox.owners WHERE id = $1 AND active FOR UPDATE", [ownerId]);
    if (!owner.rowCount) return false;
    await db.query(
      `INSERT INTO lifeinbox.owner_settings (owner_id, external_ai_enabled, ai_metadata_consent_at, ai_metadata_consent_provider)
       VALUES ($1, $2::text IS NOT NULL, CASE WHEN $2 IS NOT NULL THEN clock_timestamp() END, $2)
       ON CONFLICT (owner_id) DO UPDATE SET external_ai_enabled = EXCLUDED.external_ai_enabled,
         ai_metadata_consent_at = EXCLUDED.ai_metadata_consent_at,
         ai_metadata_consent_provider = EXCLUDED.ai_metadata_consent_provider`, [ownerId, provider],
    );
    await db.query(
      "DELETE FROM lifeinbox.ai_metadata_jobs WHERE owner_id = $1 AND status <> 'applied' AND provider IS DISTINCT FROM $2",
      [ownerId, provider],
    );
    return true;
  });
}

export async function readMetadataReview(db: DatabaseQuery, ownerId: string, itemId: string, target: MetadataTarget | null) {
  const { rows: [row] } = await db.query<Pick<MetadataReview, "item" | "job" | "sourceReady">>(
    `SELECT jsonb_build_object('id', i.id, 'kind', i.kind, 'title', i.title, 'summary', i.summary, 'tags', ARRAY(
       SELECT t.name FROM lifeinbox.item_tags a JOIN lifeinbox.tags t ON t.owner_id = a.owner_id AND t.id = a.tag_id
        WHERE a.owner_id = i.owner_id AND a.item_id = i.id ORDER BY t.name
     )) AS item, s.id IS NOT NULL AS "sourceReady",
     CASE WHEN j.request_id IS NOT NULL THEN jsonb_build_object('requestId', j.request_id, 'status', j.status,
        'draft', j.draft, 'errorCode', j.error_code) END AS job
       FROM lifeinbox.items i JOIN lifeinbox.owners o ON o.id = i.owner_id AND o.active
       LEFT JOIN lifeinbox.ai_metadata_sources s ON s.owner_id = i.owner_id AND s.id = i.id
       LEFT JOIN lifeinbox.ai_metadata_jobs j ON j.owner_id = i.owner_id AND j.item_id = i.id
         AND ((j.source_hash = s.source_hash AND j.provider = $3 AND j.model = $4) OR j.status = 'applied')
      WHERE i.owner_id = $1 AND i.id = $2`, [ownerId, itemId, target?.provider ?? null, target?.model ?? null],
  );
  return row ?? null;
}

// The service already holds the owner lock for trial and usage checks.
export async function enqueueAiMetadata(db: DatabaseQuery, ownerId: string, itemId: string, target: MetadataTarget) {
  const { rows: [source] } = await db.query<{ hash: string; status: string | null }>(
    `SELECT s.source_hash AS hash, j.status FROM lifeinbox.ai_metadata_sources s
     LEFT JOIN lifeinbox.ai_metadata_jobs j ON j.owner_id = s.owner_id AND j.item_id = s.id AND j.source_hash = s.source_hash
       AND j.provider = $3 AND j.model = $4
     WHERE s.owner_id = $1 AND s.id = $2`, [ownerId, itemId, target.provider, target.model],
  );
  if (!source) return "AI_SOURCE_NOT_READY" as const;
  if (source.status === "queued" || source.status === "running" || source.status === "ready") return null;
  const { rowCount } = await db.query(
    `INSERT INTO lifeinbox.ai_metadata_daily_usage (owner_id, usage_day, requests)
     VALUES ($1, (clock_timestamp() AT TIME ZONE 'UTC')::date, 1)
     ON CONFLICT (owner_id) DO UPDATE SET usage_day = EXCLUDED.usage_day,
       requests = CASE WHEN lifeinbox.ai_metadata_daily_usage.usage_day = EXCLUDED.usage_day
         THEN lifeinbox.ai_metadata_daily_usage.requests + 1 ELSE 1 END
     WHERE lifeinbox.ai_metadata_daily_usage.usage_day <> EXCLUDED.usage_day OR lifeinbox.ai_metadata_daily_usage.requests < 10`, [ownerId],
  );
  if (!rowCount) return "AI_DAILY_LIMIT" as const;
  await db.query(
    `INSERT INTO lifeinbox.ai_metadata_jobs (owner_id, item_id, source_hash, provider, model)
     VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (owner_id, item_id) DO UPDATE SET request_id = gen_random_uuid(), source_hash = EXCLUDED.source_hash,
       provider = EXCLUDED.provider, model = EXCLUDED.model, status = 'queued', attempt = 0,
       available_at = clock_timestamp(), lease_token = NULL, lease_expires_at = NULL,
       draft = NULL, generated_at = NULL, error_code = NULL`, [ownerId, itemId, source.hash, target.provider, target.model],
  );
  return null;
}

export async function claimAiMetadata(db: DatabaseQuery, target: MetadataTarget) {
  const { rows: [job] } = await db.query<MetadataJob>(
    `WITH exhausted AS (
       SELECT owner_id, item_id FROM lifeinbox.ai_metadata_jobs
        WHERE status = 'running' AND lease_expires_at <= clock_timestamp() AND attempt = 3
        LIMIT 20 FOR UPDATE SKIP LOCKED
     ), reaped AS (
       UPDATE lifeinbox.ai_metadata_jobs j SET status = 'failed', error_code = 'AI_TEMPORARY_FAILURE',
              lease_token = NULL, lease_expires_at = NULL
       FROM exhausted e WHERE j.owner_id = e.owner_id AND j.item_id = e.item_id
     ), ready AS (
       SELECT j.owner_id, j.item_id FROM lifeinbox.ai_metadata_jobs j
        JOIN lifeinbox.owners o ON o.id = j.owner_id AND o.active
        JOIN lifeinbox.owner_settings s ON s.owner_id = j.owner_id AND s.external_ai_enabled AND s.ai_metadata_consent_at IS NOT NULL
          AND s.ai_metadata_consent_provider = j.provider
        WHERE j.attempt < 3 AND j.provider = $1 AND j.model = $2 AND
          ((j.status = 'queued' AND j.available_at <= clock_timestamp()) OR
           (j.status = 'running' AND j.lease_expires_at <= clock_timestamp()))
        ORDER BY j.available_at LIMIT 1 FOR UPDATE OF j SKIP LOCKED
     )
     UPDATE lifeinbox.ai_metadata_jobs j SET status = 'running', attempt = j.attempt + 1,
            lease_token = gen_random_uuid(), lease_expires_at = clock_timestamp() + interval '90 seconds'
     FROM ready r WHERE r.owner_id = j.owner_id AND r.item_id = j.item_id
     RETURNING j.owner_id AS "ownerId", j.item_id AS "itemId", j.request_id AS "requestId",
               j.lease_token AS "leaseToken", j.attempt, j.provider`, [target.provider, target.model],
  );
  return job ?? null;
}

const leasedJob = `j.owner_id = $1 AND j.item_id = $2 AND j.request_id = $3
  AND j.lease_token = $4 AND j.status = 'running' AND j.lease_expires_at > clock_timestamp()`;

export function startAiMetadataDispatch(pool: Pool, job: MetadataJob,
  send: (input: { title: string; excerpt: string }, markDispatched: () => void) => Promise<MetadataOutput>) {
  return withTransaction(pool, async (db) => {
    const owner = await db.query("SELECT 1 FROM lifeinbox.owners WHERE id = $1 AND active FOR UPDATE", [job.ownerId]);
    if (!owner.rowCount || await readAiMetadataConsent(db, job.ownerId) !== job.provider) return null;
    const { rows: [input] } = await db.query<{ title: string; excerpt: string }>(
      `SELECT s.title, s.excerpt FROM lifeinbox.ai_metadata_jobs j
       JOIN lifeinbox.ai_metadata_sources s ON s.owner_id = j.owner_id AND s.id = j.item_id AND s.source_hash = j.source_hash
       JOIN lifeinbox.owner_trials t ON t.owner_id = j.owner_id AND t.ended_at IS NULL AND t.deadline > clock_timestamp()
       WHERE ${leasedJob}`, [job.ownerId, job.itemId, job.requestId, job.leaseToken],
    );
    if (!input) return null;
    // The SDK prepares requests asynchronously. Hold the consent lock until fetch starts.
    const dispatched = Promise.withResolvers<void>();
    const pending = send(input, dispatched.resolve).catch((): MetadataOutput => ({ code: "AI_TEMPORARY_FAILURE", retryable: true }));
    await Promise.race([dispatched.promise, pending]);
    return { pending };
  });
}

export function finishAiMetadata(pool: Pool, job: MetadataJob, output: MetadataOutput) {
  return withTransaction(pool, async (db) => {
    const owner = await db.query("SELECT 1 FROM lifeinbox.owners WHERE id = $1 AND active FOR UPDATE", [job.ownerId]);
    if (!owner.rowCount || await readAiMetadataConsent(db, job.ownerId) !== job.provider) return false;
    const ready = "data" in output;
    const status = ready ? "ready" : output.retryable && job.attempt < 3 ? "queued" : "failed";
    const result = await db.query(
      `UPDATE lifeinbox.ai_metadata_jobs j SET status = $5, draft = $6::jsonb, error_code = $7,
         generated_at = CASE WHEN $5 = 'ready' THEN clock_timestamp() END,
         available_at = clock_timestamp() + ($8::integer * interval '1 second'), lease_token = NULL, lease_expires_at = NULL
       WHERE ${leasedJob} AND ($5 = 'failed' OR EXISTS (
         SELECT 1 FROM lifeinbox.ai_metadata_sources s WHERE s.owner_id = j.owner_id AND s.id = j.item_id AND s.source_hash = j.source_hash
       ))`, [job.ownerId, job.itemId, job.requestId, job.leaseToken, status,
        ready ? JSON.stringify(output.data) : null, ready ? null : output.code, job.attempt * 20],
    );
    return Boolean(result.rowCount);
  });
}

export async function acceptAiMetadataDraft(db: DatabaseQuery, ownerId: string, itemId: string, requestId: string) {
  const result = await db.query(
    `UPDATE lifeinbox.ai_metadata_jobs j SET status = 'applied', draft = NULL
       FROM lifeinbox.ai_metadata_sources s
      WHERE j.owner_id = $1 AND j.item_id = $2 AND j.request_id = $3 AND j.status = 'ready'
        AND s.owner_id = j.owner_id AND s.id = j.item_id AND s.source_hash = j.source_hash`, [ownerId, itemId, requestId],
  );
  return Boolean(result.rowCount);
}

export function updateApprovedMetadata(db: DatabaseQuery, ownerId: string, itemId: string, fields: MetadataApproval) {
  return db.query(
    `UPDATE lifeinbox.items SET title = coalesce($3, title), summary = $4, updated_at = clock_timestamp()
       WHERE owner_id = $1 AND id = $2`, [ownerId, itemId, fields.title, fields.summary],
  );
}
