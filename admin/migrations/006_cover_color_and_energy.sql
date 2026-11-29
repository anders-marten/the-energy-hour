-- Derived presentation data computed by media-job: the player panel's
-- background colour (from the cover) and the published energy curve that
-- the player draws as its waveform seek bar. Both are written to
-- playlist.json as "color" and "energy". energy_hour_media_job_app already
-- has UPDATE on energy_hour.track (see 003_track_processing.sql).
ALTER TABLE energy_hour.track ADD COLUMN IF NOT EXISTS cover_color text;
ALTER TABLE energy_hour.track ADD COLUMN IF NOT EXISTS energy_object_key text;
