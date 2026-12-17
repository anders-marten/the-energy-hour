-- A track's own pictures for the song's scene (AND-173), shown in turn with
-- the cover. The admin adds the row and the upload; media-job renders the
-- variants, a JSON array of {"key", "width", "height"}, and sets 'ready'.
-- The focus is the part of the picture that a crop must keep, in percent.
CREATE TABLE IF NOT EXISTS energy_hour.track_image (
  id uuid PRIMARY KEY,
  track_id text NOT NULL REFERENCES energy_hour.track(id) ON DELETE CASCADE,
  position integer NOT NULL DEFAULT 0,
  focus_x smallint NOT NULL DEFAULT 50 CHECK (focus_x BETWEEN 0 AND 100),
  focus_y smallint NOT NULL DEFAULT 50 CHECK (focus_y BETWEEN 0 AND 100),
  upload_key text NOT NULL,
  variants jsonb,
  state text NOT NULL DEFAULT 'requested' CHECK (state IN ('requested', 'validated', 'ready', 'failed')),
  failure_reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS track_image_track_idx ON energy_hour.track_image(track_id, position);

GRANT SELECT, INSERT, UPDATE, DELETE ON energy_hour.track_image TO :"app_role";
GRANT SELECT, UPDATE (variants, state, failure_reason, updated_at) ON energy_hour.track_image TO energy_hour_media_job_app;
