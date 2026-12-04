ALTER TABLE lifeinbox.processing_jobs DROP CONSTRAINT processing_jobs_kind_check;
ALTER TABLE lifeinbox.processing_jobs ADD CHECK (kind IN ('url_extract', 'file_extract'));

CREATE TABLE lifeinbox.upload_reservations (
  owner_id uuid NOT NULL REFERENCES lifeinbox.owners (id),
  id uuid NOT NULL,
  object_key text NOT NULL UNIQUE,
  filename text NOT NULL,
  title text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('image', 'pdf', 'document')),
  mime text NOT NULL,
  size_bytes integer NOT NULL CHECK (size_bytes BETWEEN 1 AND 20971520),
  state text NOT NULL DEFAULT 'reserved'
    CHECK (state IN ('reserved', 'writing', 'stored', 'complete', 'cleanup', 'deleting')),
  expires_at timestamptz NOT NULL,
  cleanup_after timestamptz NOT NULL,
  cleanup_token uuid,
  PRIMARY KEY (owner_id, id)
);

CREATE INDEX upload_reservations_cleanup_idx ON lifeinbox.upload_reservations (cleanup_after)
  WHERE state <> 'complete';

CREATE TABLE lifeinbox.files (
  owner_id uuid NOT NULL,
  item_id uuid NOT NULL,
  PRIMARY KEY (owner_id, item_id),
  FOREIGN KEY (owner_id, item_id) REFERENCES lifeinbox.items (owner_id, id) ON DELETE CASCADE,
  FOREIGN KEY (owner_id, item_id) REFERENCES lifeinbox.upload_reservations (owner_id, id)
);
