-- Adds the 'validated' upload state and a failure reason for the
-- server-side validation step (see docs/TRACK_UPLOAD_PLAN.md, "Server-side
-- validering").
ALTER TABLE energy_hour.track_upload DROP CONSTRAINT track_upload_state_check;
ALTER TABLE energy_hour.track_upload ADD CONSTRAINT track_upload_state_check
  CHECK (state IN ('requested', 'uploaded', 'validated', 'failed'));
ALTER TABLE energy_hour.track_upload ADD COLUMN IF NOT EXISTS failure_reason text;
