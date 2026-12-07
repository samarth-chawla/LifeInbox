ALTER TABLE lifeinbox.owner_settings
  ADD COLUMN ai_metadata_consent_provider text;

-- OpenAI was the sole provider in migration 009's application version.
UPDATE lifeinbox.owner_settings
   SET ai_metadata_consent_provider = 'openai'
 WHERE external_ai_enabled AND ai_metadata_consent_at IS NOT NULL;
