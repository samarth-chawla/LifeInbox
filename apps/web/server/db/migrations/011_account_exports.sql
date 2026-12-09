CREATE TABLE lifeinbox.account_exports (
  owner_id uuid NOT NULL REFERENCES lifeinbox.owners (id),
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'ready', 'failed', 'expired')),
  attempt smallint NOT NULL DEFAULT 0 CHECK (attempt BETWEEN 0 AND 3),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  available_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  lease_token uuid,
  lease_expires_at timestamptz,
  snapshot_at timestamptz,
  expires_at timestamptz,
  object_key text UNIQUE,
  error_code text,
  PRIMARY KEY (owner_id, id),
  CHECK ((status = 'running') = (lease_token IS NOT NULL AND lease_expires_at IS NOT NULL)),
  CHECK ((lease_token IS NULL) = (lease_expires_at IS NULL)),
  CHECK ((status = 'ready') = (object_key IS NOT NULL)),
  CHECK (status <> 'ready' OR (expires_at IS NOT NULL AND snapshot_at IS NOT NULL))
);

CREATE INDEX account_exports_latest_idx ON lifeinbox.account_exports (owner_id, created_at DESC, id DESC);
CREATE INDEX account_exports_ready_idx ON lifeinbox.account_exports (available_at) WHERE status = 'queued';
CREATE INDEX account_exports_leases_idx ON lifeinbox.account_exports (lease_expires_at) WHERE status = 'running';
CREATE UNIQUE INDEX account_exports_one_pending_idx ON lifeinbox.account_exports (owner_id)
  WHERE status IN ('queued', 'running');

-- Record each attempt's unique object key before uploading, so cleanup can recover after a crash.
CREATE TABLE lifeinbox.export_objects (
  object_key text PRIMARY KEY,
  owner_id uuid NOT NULL,
  export_id uuid NOT NULL,
  cleanup_after timestamptz NOT NULL,
  FOREIGN KEY (owner_id, export_id) REFERENCES lifeinbox.account_exports (owner_id, id)
);

CREATE INDEX export_objects_cleanup_idx ON lifeinbox.export_objects (cleanup_after);
