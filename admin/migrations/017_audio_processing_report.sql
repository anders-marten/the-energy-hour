-- media-job loudness-normalises every audio upload before it is published
-- (see media-job/src/loudness.js). The measurements, the gain it applied
-- and the wall-clock time of each pass are kept per upload for debugging,
-- also when processing fails. The original upload itself is never changed.
ALTER TABLE energy_hour.track_upload ADD COLUMN IF NOT EXISTS audio_processing jsonb;

GRANT UPDATE (audio_processing) ON energy_hour.track_upload TO energy_hour_media_job_app;
