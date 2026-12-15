-- The original a remix was made from (AND-167). One way: the remix points at
-- its original by track id, so the link survives a new title or a move to
-- another artist, and the original itself is never changed. A track's remixes
-- are the rows that point at it. Deleting the original leaves the remix
-- without a link.
ALTER TABLE energy_hour.track ADD COLUMN IF NOT EXISTS remix_of_id text
  CONSTRAINT track_remix_of_fkey REFERENCES energy_hour.track(id) ON DELETE SET NULL
  CONSTRAINT track_remix_of_other CHECK (remix_of_id <> id);

CREATE INDEX IF NOT EXISTS track_remix_of_idx ON energy_hour.track(remix_of_id) WHERE remix_of_id IS NOT NULL;
