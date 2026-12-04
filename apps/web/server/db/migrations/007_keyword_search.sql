CREATE FUNCTION lifeinbox.search_terms(value text) RETURNS text
LANGUAGE sql IMMUTABLE PARALLEL SAFE
SET search_path = pg_catalog
RETURN regexp_replace(coalesce(value, ''), '[[:punct:]]+', ' ', 'g');

CREATE FUNCTION lifeinbox.search_tokens(value text) RETURNS tsvector
LANGUAGE sql IMMUTABLE PARALLEL SAFE
SET search_path = pg_catalog
RETURN to_tsvector('simple'::regconfig, lifeinbox.search_terms(value));

CREATE FUNCTION lifeinbox.item_search_document(
  title text, note text, url text, extracted_title text, description text, extracted text
) RETURNS tsvector
LANGUAGE sql IMMUTABLE PARALLEL SAFE
SET search_path = pg_catalog
RETURN setweight(lifeinbox.search_tokens(title), 'A') ||
  setweight(lifeinbox.search_tokens(concat_ws(' ', extracted_title, description)), 'B') ||
  setweight(lifeinbox.search_tokens(url), 'C') ||
  setweight(lifeinbox.search_tokens(concat_ws(' ', note, extracted)), 'D');

ALTER TABLE lifeinbox.items ADD COLUMN keyword_document tsvector GENERATED ALWAYS AS (
  lifeinbox.item_search_document(title, note_text, original_url, extracted_title, extracted_description, extracted_text)
) STORED;

CREATE INDEX items_keyword_document_idx ON lifeinbox.items USING gin (keyword_document);
