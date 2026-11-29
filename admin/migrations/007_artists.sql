-- Several artists on one platform (Trakks, AND-130 in Linear). Every track
-- belongs to an artist; The Energy Hour is the first one and owns all
-- existing tracks.
--
-- During the transition artist_id defaults to The Energy Hour, so code that
-- creates tracks (admin's createTrack, import-legacy-tracks.js, the tests)
-- keeps working unchanged until admin can choose an artist (AND-132), which
-- will drop the default.
--
-- Listening statistics need no artist column of their own: track ids are
-- unique across artists, so per-artist counts join through the track.

CREATE TABLE IF NOT EXISTS energy_hour.artist (
  id uuid PRIMARY KEY,
  slug text NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  name text NOT NULL,
  site_url text,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Matches artists/the-energy-hour/artist.json.
INSERT INTO energy_hour.artist (id, slug, name, site_url)
VALUES ('6f1c3a52-0d1e-4d8a-9c55-2b7e4c1f9a01', 'the-energy-hour', 'The Energy Hour', 'https://the-energy-hour.com')
ON CONFLICT (id) DO NOTHING;

ALTER TABLE energy_hour.track ADD COLUMN IF NOT EXISTS artist_id uuid REFERENCES energy_hour.artist(id);
UPDATE energy_hour.track SET artist_id = '6f1c3a52-0d1e-4d8a-9c55-2b7e4c1f9a01' WHERE artist_id IS NULL;
ALTER TABLE energy_hour.track ALTER COLUMN artist_id SET DEFAULT '6f1c3a52-0d1e-4d8a-9c55-2b7e4c1f9a01';
ALTER TABLE energy_hour.track ALTER COLUMN artist_id SET NOT NULL;

-- A slug (the /tracks/<slug>/ path) only has to be unique per artist: two
-- artists can have a song with the same title.
ALTER TABLE energy_hour.track DROP CONSTRAINT IF EXISTS track_slug_key;
CREATE UNIQUE INDEX IF NOT EXISTS track_artist_slug_key ON energy_hour.track (artist_id, slug);
CREATE INDEX IF NOT EXISTS track_artist_idx ON energy_hour.track (artist_id);

GRANT SELECT ON energy_hour.artist TO :"app_role";
GRANT SELECT ON energy_hour.artist TO energy_hour_media_job_app;
