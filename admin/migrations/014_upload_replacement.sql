-- A published track can get a new audio file or cover (see handler.js's
-- validateUpload). media-job then processes only the uploads it has not
-- processed yet, so each upload ends as 'processed' or 'failed' once the
-- job is done with it.
ALTER TABLE energy_hour.track_upload DROP CONSTRAINT IF EXISTS track_upload_state_check;
ALTER TABLE energy_hour.track_upload ADD CONSTRAINT track_upload_state_check
  CHECK (state IN ('requested', 'uploaded', 'validated', 'processed', 'failed'));

-- The uploads processed tracks already went live with.
UPDATE energy_hour.track_upload u SET state = 'processed', updated_at = now()
FROM energy_hour.track t
WHERE u.track_id = t.id AND u.state = 'validated' AND t.status IN ('ready', 'published');

GRANT UPDATE (state, failure_reason, updated_at) ON energy_hour.track_upload TO energy_hour_media_job_app;
