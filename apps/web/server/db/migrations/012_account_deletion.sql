CREATE TABLE lifeinbox.account_deletions (
  owner_id uuid PRIMARY KEY REFERENCES lifeinbox.owners (id),
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'failed')),
  requested_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  available_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  failures smallint NOT NULL DEFAULT 0 CHECK (failures BETWEEN 0 AND 5),
  lease_token uuid,
  lease_expires_at timestamptz,
  CHECK ((status = 'running') = (lease_token IS NOT NULL AND lease_expires_at IS NOT NULL)),
  CHECK ((lease_token IS NULL) = (lease_expires_at IS NULL))
);

CREATE INDEX account_deletions_ready_idx ON lifeinbox.account_deletions (available_at) WHERE status = 'queued';
CREATE INDEX account_deletions_leases_idx ON lifeinbox.account_deletions (lease_expires_at) WHERE status = 'running';

CREATE TABLE lifeinbox.account_deletion_objects (
  owner_id uuid NOT NULL REFERENCES lifeinbox.account_deletions (owner_id) ON DELETE CASCADE,
  object_key text NOT NULL,
  remove_after timestamptz NOT NULL,
  PRIMARY KEY (owner_id, object_key)
);

CREATE INDEX account_deletion_objects_due_idx ON lifeinbox.account_deletion_objects (owner_id, remove_after);

CREATE TABLE lifeinbox.account_deletion_limits (
  owner_id uuid PRIMARY KEY REFERENCES lifeinbox.owners (id) ON DELETE CASCADE,
  window_start timestamptz NOT NULL DEFAULT clock_timestamp(),
  attempts smallint NOT NULL DEFAULT 1 CHECK (attempts BETWEEN 1 AND 5)
);

-- Serialize session inserts against the deletion transaction even when sign-in passed an earlier auth check.
CREATE FUNCTION lifeinbox.require_active_session_owner() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  PERFORM 1 FROM lifeinbox.owner_identities i JOIN lifeinbox.owners o ON o.id = i.owner_id
    WHERE i.provider = 'better-auth' AND i.subject = NEW."userId" AND o.active
    FOR SHARE OF o;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'LifeInbox owner is unavailable' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER lifeinbox_require_active_session_owner
BEFORE INSERT ON auth."session"
FOR EACH ROW EXECUTE FUNCTION lifeinbox.require_active_session_owner();

-- A reset request may have read the auth user before deletion started.
CREATE FUNCTION lifeinbox.require_active_reset_owner() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  IF NEW."identifier" LIKE 'reset-password:%' THEN
    PERFORM 1 FROM lifeinbox.owner_identities i JOIN lifeinbox.owners o ON o.id = i.owner_id
      WHERE i.provider = 'better-auth' AND i.subject = NEW."value" AND o.active
      FOR SHARE OF o;
    IF NOT FOUND THEN RETURN NULL; END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER lifeinbox_require_active_reset_owner
BEFORE INSERT ON auth."verification"
FOR EACH ROW EXECUTE FUNCTION lifeinbox.require_active_reset_owner();

-- Better Auth's verification rows have no user foreign key.
CREATE FUNCTION lifeinbox.remove_auth_verifications() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  DELETE FROM auth."verification"
   WHERE ("identifier" LIKE 'reset-password:%' AND "value" = OLD.id)
     OR "identifier" IN (
       'email-verification-otp-' || lower(OLD.email),
       'forget-password-otp-' || lower(OLD.email),
       'sign-in-otp-' || lower(OLD.email),
       'change-email-otp-' || lower(OLD.email)
     );
  RETURN OLD;
END;
$$;

CREATE TRIGGER lifeinbox_remove_auth_verifications
AFTER DELETE ON auth."user"
FOR EACH ROW EXECUTE FUNCTION lifeinbox.remove_auth_verifications();
