CREATE EXTENSION IF NOT EXISTS vector;

ALTER TABLE lifeinbox.owner_settings ADD COLUMN semantic_search_enabled boolean NOT NULL DEFAULT false;
CREATE INDEX owner_settings_semantic_enabled_idx ON lifeinbox.owner_settings (owner_id) WHERE semantic_search_enabled;

CREATE TABLE lifeinbox.embedding_jobs (
  owner_id uuid NOT NULL,
  item_id uuid NOT NULL,
  model_key text NOT NULL,
  source_revision integer NOT NULL CHECK (source_revision > 0),
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'succeeded', 'failed')),
  attempt integer NOT NULL DEFAULT 0 CHECK (attempt BETWEEN 0 AND 3),
  available_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  lease_token uuid,
  lease_expires_at timestamptz,
  PRIMARY KEY (owner_id, item_id, model_key),
  FOREIGN KEY (owner_id, item_id) REFERENCES lifeinbox.items (owner_id, id) ON DELETE CASCADE,
  CHECK ((status = 'running') = (lease_token IS NOT NULL AND lease_expires_at IS NOT NULL)),
  CHECK ((lease_token IS NULL) = (lease_expires_at IS NULL))
);

CREATE INDEX embedding_jobs_ready_idx ON lifeinbox.embedding_jobs (model_key, available_at)
  WHERE status = 'queued';
CREATE INDEX embedding_jobs_lease_idx ON lifeinbox.embedding_jobs (model_key, lease_expires_at)
  WHERE status = 'running';

CREATE TABLE lifeinbox.embedding_chunks (
  owner_id uuid NOT NULL,
  item_id uuid NOT NULL,
  model_key text NOT NULL,
  ordinal smallint NOT NULL CHECK (ordinal BETWEEN 0 AND 47),
  chunk_text text NOT NULL CHECK (length(chunk_text) BETWEEN 1 AND 1000),
  embedding vector(384) NOT NULL,
  PRIMARY KEY (owner_id, item_id, model_key, ordinal),
  FOREIGN KEY (owner_id, item_id, model_key)
    REFERENCES lifeinbox.embedding_jobs (owner_id, item_id, model_key) ON DELETE CASCADE
);

CREATE VIEW lifeinbox.embedding_sources AS
SELECT i.owner_id, i.id, i.source_revision,
       concat_ws(E'\n', i.title, i.note_text, i.extracted_title, i.extracted_description, i.extracted_text) AS source_text
FROM lifeinbox.items i
WHERE i.kind = 'note' OR (i.extracted_text IS NOT NULL AND EXISTS (
  SELECT 1 FROM lifeinbox.processing_jobs j
   WHERE j.owner_id = i.owner_id AND j.item_id = i.id AND j.source_revision = i.source_revision
     AND j.kind = CASE WHEN i.kind = 'url' THEN 'url_extract' ELSE 'file_extract' END
     AND j.status = 'succeeded'
));

CREATE FUNCTION lifeinbox.invalidate_embeddings() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  DELETE FROM lifeinbox.embedding_jobs WHERE owner_id = NEW.owner_id AND item_id = NEW.id;
  RETURN NEW;
END;
$$;

CREATE TRIGGER invalidate_embeddings_on_edit AFTER UPDATE ON lifeinbox.items
FOR EACH ROW WHEN (
  (OLD.title, OLD.note_text, OLD.source_revision, OLD.extracted_title, OLD.extracted_description, OLD.extracted_text)
  IS DISTINCT FROM
  (NEW.title, NEW.note_text, NEW.source_revision, NEW.extracted_title, NEW.extracted_description, NEW.extracted_text)
) EXECUTE FUNCTION lifeinbox.invalidate_embeddings();
