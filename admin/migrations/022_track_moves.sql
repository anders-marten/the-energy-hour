-- Where a published track has lived before it was moved to another artist
-- (admin/src/handler.js, moveTrack): the artist it left and the address it
-- had there. The site builds put a page at that address that forwards to the
-- track's current one. One row per former artist; moving back removes it.
CREATE TABLE IF NOT EXISTS energy_hour.track_move (
  track_id text NOT NULL REFERENCES energy_hour.track(id) ON DELETE CASCADE,
  artist_id uuid NOT NULL REFERENCES energy_hour.artist(id) ON DELETE CASCADE,
  slug text NOT NULL,
  moved_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (track_id, artist_id)
);
GRANT SELECT, INSERT, UPDATE, DELETE ON energy_hour.track_move TO :"app_role";

-- What the builds need to know: old artist and address, and where the track
-- is now. A view, so the CI build reader does not get to read the tracks
-- themselves. An artist that is not built has no page to forward to.
CREATE OR REPLACE VIEW energy_hour.moved_track AS
SELECT t.id AS track_id, source.slug AS from_artist, m.slug AS from_slug,
  target.slug AS to_artist, t.slug AS to_slug
FROM energy_hour.track_move m
JOIN energy_hour.track t ON t.id = m.track_id AND t.artist_id <> m.artist_id
JOIN energy_hour.artist source ON source.id = m.artist_id
JOIN energy_hour.artist target ON target.id = t.artist_id
WHERE t.submitted_at IS NOT NULL AND target.build_enabled;
GRANT SELECT ON energy_hour.moved_track TO :"app_role";

DO $$
BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'energy_hour_artist_build_reader') THEN
    GRANT SELECT ON energy_hour.moved_track TO energy_hour_artist_build_reader;
  END IF;
END
$$;
