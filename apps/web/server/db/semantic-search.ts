import "server-only";
import { searchLimits, type SearchItem, type SearchParams } from "../../lib/search.ts";
import { embeddingModelKey, serializeEmbedding } from "../embeddings/model.ts";
import type { DatabaseQuery } from "./transaction.ts";

type ResultRow = Omit<SearchItem, "createdAt"> & { createdAt: Date };

export async function findSemanticItems(db: DatabaseQuery, ownerId: string, queryVector: number[], params: SearchParams) {
  const { rows } = await db.query<ResultRow>(
    `WITH eligible AS MATERIALIZED (
       SELECT i.owner_id, i.id, i.kind, i.title, i.created_at, i.original_url, r.filename,
              coalesce(tags.names, ARRAY[]::text[]) AS tags
       FROM lifeinbox.items i
       JOIN lifeinbox.owners o ON o.id = i.owner_id AND o.active
       JOIN lifeinbox.owner_settings s ON s.owner_id = o.id AND s.semantic_search_enabled
       JOIN lifeinbox.embedding_sources e ON e.owner_id = i.owner_id AND e.id = i.id
       JOIN lifeinbox.embedding_jobs j ON j.owner_id = i.owner_id AND j.item_id = i.id
         AND j.source_revision = i.source_revision AND j.model_key = $2 AND j.status = 'succeeded'
       LEFT JOIN lifeinbox.files f ON f.owner_id = i.owner_id AND f.item_id = i.id
       LEFT JOIN lifeinbox.upload_reservations r ON r.owner_id = f.owner_id AND r.id = f.item_id AND r.state = 'complete'
       LEFT JOIN LATERAL (
         SELECT array_agg(t.name ORDER BY t.name) AS names FROM lifeinbox.item_tags a
         JOIN lifeinbox.tags t ON t.owner_id = a.owner_id AND t.id = a.tag_id
         WHERE a.owner_id = i.owner_id AND a.item_id = i.id
       ) tags ON true
       WHERE i.owner_id = $1 AND (i.kind IN ('note','url') OR r.id IS NOT NULL)
         AND ($4::text IS NULL OR i.kind = $4) AND ($5::text IS NULL OR $5 = ANY(tags.names))
         AND ($6::date IS NULL OR i.created_at >= $6::timestamp AT TIME ZONE 'UTC')
         AND ($7::date IS NULL OR i.created_at < ($7::date + 1)::timestamp AT TIME ZONE 'UTC')
     ), best AS (
       SELECT DISTINCT ON (i.id) i.*, left(c.chunk_text, 360) AS snippet, c.embedding <=> $3::vector AS distance
       FROM eligible i JOIN lifeinbox.embedding_chunks c ON c.owner_id = i.owner_id AND c.item_id = i.id AND c.model_key = $2
       ORDER BY i.id, distance ASC, c.ordinal ASC
     )
     SELECT id, kind, title, created_at AS "createdAt", original_url AS "originalUrl", filename, tags, snippet
       FROM best ORDER BY distance ASC, created_at DESC, id DESC LIMIT $8 OFFSET $9`,
    [ownerId, embeddingModelKey, serializeEmbedding(queryVector), params.kind, params.tag, params.from, params.to,
      searchLimits.pageSize + 1, (params.page - 1) * searchLimits.pageSize],
  );
  return {
    items: rows.slice(0, searchLimits.pageSize).map((row) => ({ ...row, createdAt: row.createdAt.toISOString() })),
    page: params.page,
    hasMore: params.page < searchLimits.page && rows.length > searchLimits.pageSize,
  };
}
