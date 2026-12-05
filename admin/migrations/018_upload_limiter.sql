-- Whether media-job may use its true-peak limiter on an audio upload (see
-- media-job/src/loudness.js): on by default, and the admin can switch it off
-- per upload. Ignored for covers.
ALTER TABLE energy_hour.track_upload ADD COLUMN IF NOT EXISTS limiter boolean NOT NULL DEFAULT true;
