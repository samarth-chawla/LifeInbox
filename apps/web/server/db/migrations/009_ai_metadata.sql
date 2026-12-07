ALTER TABLE lifeinbox.owner_settings ADD COLUMN ai_metadata_consent_at timestamptz;

ALTER TABLE lifeinbox.items ADD COLUMN summary text CHECK (summary IS NULL OR char_length(summary) BETWEEN 1 AND 600);

CREATE INDEX items_summary_search_idx ON lifeinbox.items USING gin (lifeinbox.search_tokens(summary))
  WHERE summary IS NOT NULL;

CREATE TABLE lifeinbox.ai_metadata_jobs (
  owner_id uuid NOT NULL,
  item_id uuid NOT NULL,
  request_id uuid NOT NULL DEFAULT gen_random_uuid(),
  source_hash text NOT NULL,
  provider text NOT NULL,
  model text NOT NULL,
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','running','ready','failed','applied')),
  attempt integer NOT NULL DEFAULT 0 CHECK (attempt BETWEEN 0 AND 3),
  available_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  lease_token uuid,
  lease_expires_at timestamptz,
  draft jsonb,
  generated_at timestamptz,
  error_code text,
  PRIMARY KEY (owner_id, item_id),
  FOREIGN KEY (owner_id, item_id) REFERENCES lifeinbox.items (owner_id, id) ON DELETE CASCADE,
  CHECK ((status = 'running') = (lease_token IS NOT NULL)),
  CHECK ((lease_token IS NULL) = (lease_expires_at IS NULL)),
  CHECK ((status = 'ready') = (draft IS NOT NULL))
);

CREATE INDEX ai_metadata_ready_idx ON lifeinbox.ai_metadata_jobs (available_at) WHERE status = 'queued';
CREATE INDEX ai_metadata_leases_idx ON lifeinbox.ai_metadata_jobs (lease_expires_at) WHERE status = 'running';

CREATE TABLE lifeinbox.ai_metadata_daily_usage (
  owner_id uuid PRIMARY KEY REFERENCES lifeinbox.owners (id) ON DELETE CASCADE,
  usage_day date NOT NULL,
  requests integer NOT NULL CHECK (requests BETWEEN 1 AND 10)
);

CREATE VIEW lifeinbox.ai_metadata_sources AS
SELECT i.owner_id, i.id, i.title, input.excerpt,
       encode(sha256(convert_to(jsonb_build_array(i.source_revision, extract(epoch FROM i.updated_at),
         i.title, input.excerpt)::text, 'UTF8')), 'hex') AS source_hash
  FROM lifeinbox.items i
  JOIN lifeinbox.embedding_sources s ON s.owner_id = i.owner_id AND s.id = i.id
 CROSS JOIN LATERAL (SELECT left(coalesce(i.note_text, i.extracted_text), 6000) AS excerpt) input
 WHERE btrim(input.excerpt) <> '';
