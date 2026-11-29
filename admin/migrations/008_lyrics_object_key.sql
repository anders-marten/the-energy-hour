-- Existing tracks resolve this key from their published playlist entry.
ALTER TABLE energy_hour.track ADD COLUMN IF NOT EXISTS lyrics_object_key text;
