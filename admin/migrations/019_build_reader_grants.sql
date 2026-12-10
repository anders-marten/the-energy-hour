-- The CI build reader (energy_hour_artist_build_reader, ARTIST_PROFILE_DATABASE_URL)
-- only reads artist profiles: list-build-targets.js, build-artist-site.js and
-- build-trakks-directory.js query energy_hour.artist and nothing else. It had
-- been granted SELECT on every table, admin accounts and login challenges
-- included, so reduce it to that one table. Skipped where the role does not
-- exist (local and CI test databases).
DO $$
BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'energy_hour_artist_build_reader') THEN
    REVOKE ALL ON ALL TABLES IN SCHEMA energy_hour FROM energy_hour_artist_build_reader;
    REVOKE ALL ON ALL SEQUENCES IN SCHEMA energy_hour FROM energy_hour_artist_build_reader;
    GRANT USAGE ON SCHEMA energy_hour TO energy_hour_artist_build_reader;
    GRANT SELECT ON energy_hour.artist TO energy_hour_artist_build_reader;
  END IF;
END
$$;
