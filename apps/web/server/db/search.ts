import "server-only";
import { searchLimits, type SearchItem, type SearchParams } from "../../lib/search.ts";
import type { DatabaseQuery } from "./transaction.ts";

type ResultRow = Omit<SearchItem, "createdAt"> & { createdAt: Date };

export async function searchSavedItems(db: DatabaseQuery, ownerId: string, params: SearchParams) {
  const { rows } = await db.query<ResultRow>(
    `WITH terms AS (
       SELECT plainto_tsquery('simple', lifeinbox.search_terms($2::text)) AS keywords,
              plainto_tsquery('simple', (tsvector_to_array(lifeinbox.search_tokens($2)))[1]) AS anchor
     ), candidates AS (
       SELECT i.id FROM lifeinbox.items i CROSS JOIN terms t
       WHERE i.owner_id = $1 AND ($2::text IS NULL OR i.keyword_document @@ t.anchor)
       UNION
       SELECT a.item_id FROM lifeinbox.tags n
       JOIN lifeinbox.item_tags a ON a.owner_id = n.owner_id AND a.tag_id = n.id
       CROSS JOIN terms t
       WHERE n.owner_id = $1 AND lifeinbox.search_tokens(n.name) @@ t.anchor
       UNION
       SELECT r.id FROM lifeinbox.upload_reservations r CROSS JOIN terms t
       WHERE r.owner_id = $1 AND r.state = 'complete' AND lifeinbox.search_tokens(r.filename) @@ t.anchor
       UNION
       SELECT i.id FROM lifeinbox.items i CROSS JOIN terms t
       WHERE i.owner_id = $1 AND i.summary IS NOT NULL AND lifeinbox.search_tokens(i.summary) @@ t.anchor
     ), owned AS (
       SELECT i.id, i.kind, i.title, i.created_at, i.original_url, i.note_text, i.summary, r.filename,
              coalesce(tags.names, ARRAY[]::text[]) AS tags,
              CASE WHEN j.status = 'succeeded' THEN i.extracted_text END AS extracted_text,
              CASE WHEN j.status = 'succeeded' THEN i.extracted_title END AS extracted_title,
              CASE WHEN j.status = 'succeeded' THEN i.extracted_description END AS extracted_description,
              CASE WHEN j.status = 'succeeded' OR i.kind = 'note' THEN i.keyword_document
                   ELSE lifeinbox.item_search_document(i.title, i.note_text, i.original_url, NULL, NULL, NULL)
              END AS item_document
       FROM candidates c
       JOIN lifeinbox.items i ON i.owner_id = $1 AND i.id = c.id
       JOIN lifeinbox.owners o ON o.id = i.owner_id AND o.active
       LEFT JOIN lifeinbox.files f ON f.owner_id = i.owner_id AND f.item_id = i.id
       LEFT JOIN lifeinbox.upload_reservations r ON r.owner_id = f.owner_id AND r.id = f.item_id AND r.state = 'complete'
       LEFT JOIN lifeinbox.processing_jobs j ON j.owner_id = i.owner_id AND j.item_id = i.id
         AND j.source_revision = i.source_revision AND j.kind = CASE WHEN i.kind = 'url' THEN 'url_extract' ELSE 'file_extract' END
       LEFT JOIN LATERAL (
         SELECT array_agg(tag.name ORDER BY tag.name) AS names
         FROM lifeinbox.item_tags it
         JOIN lifeinbox.tags tag ON tag.owner_id = it.owner_id AND tag.id = it.tag_id
         WHERE it.owner_id = i.owner_id AND it.item_id = i.id
       ) tags ON true
       WHERE (i.kind IN ('note', 'url') OR r.id IS NOT NULL)
         AND ($3::text IS NULL OR i.kind = $3)
         AND ($4::text IS NULL OR $4 = ANY(tags.names))
         AND ($5::date IS NULL OR i.created_at >= $5::timestamp AT TIME ZONE 'UTC')
         AND ($6::date IS NULL OR i.created_at < ($6::date + 1)::timestamp AT TIME ZONE 'UTC')
     ), searchable AS (
       SELECT owned.*, item_document || setweight(lifeinbox.search_tokens(concat_ws(' ', summary, filename, array_to_string(tags, ' '))), 'B') AS document
       FROM owned
     ), ranked AS MATERIALIZED (
       SELECT searchable.*, CASE WHEN $2::text IS NULL THEN 0 ELSE ts_rank(document, keywords) END AS rank
       FROM searchable CROSS JOIN terms
       WHERE $2::text IS NULL OR document @@ keywords
       ORDER BY rank DESC, created_at DESC, id DESC LIMIT $7 OFFSET $8
     )
     SELECT id, kind, title, created_at AS "createdAt", tags, filename, original_url AS "originalUrl",
            left(CASE WHEN $2::text IS NULL THEN coalesce(summary, note_text, extracted_text, filename, original_url, title)
                 ELSE ts_headline('simple', concat_ws(' ', note_text, extracted_text, title, extracted_title,
                       extracted_description, summary, filename, original_url, array_to_string(tags, ' ')), keywords,
                       'StartSel="", StopSel="", MaxFragments=2, MinWords=6, MaxWords=20') END, 360) AS snippet
     FROM ranked CROSS JOIN terms ORDER BY rank DESC, created_at DESC, id DESC`,
    [ownerId, params.q, params.kind, params.tag, params.from, params.to, searchLimits.pageSize + 1,
      (params.page - 1) * searchLimits.pageSize],
  );
  const items = rows.slice(0, searchLimits.pageSize).map((row) => ({ ...row, createdAt: row.createdAt.toISOString() }));
  return { items, page: params.page, hasMore: params.page < searchLimits.page && rows.length > searchLimits.pageSize };
}
