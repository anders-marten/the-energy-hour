-- Adds a track-level failure reason for processing errors (see
-- docs/TRACK_UPLOAD_PLAN.md, "Ljud och bildbearbetning") and grants the
-- media job's own, separate database role access to the schema. Apply the
-- media-job Terraform resources (which create the energy_hour_media_job_app
-- role) before running this migration - see deploy/infra/media-job.tf.
ALTER TABLE energy_hour.track ADD COLUMN IF NOT EXISTS failure_reason text;

GRANT USAGE ON SCHEMA energy_hour TO energy_hour_media_job_app;
GRANT SELECT, UPDATE ON energy_hour.track TO energy_hour_media_job_app;
GRANT SELECT ON energy_hour.track_upload TO energy_hour_media_job_app;
GRANT SELECT ON energy_hour.track_release TO energy_hour_media_job_app;
GRANT SELECT ON energy_hour.track_link TO energy_hour_media_job_app;
GRANT SELECT, INSERT ON energy_hour.admin_audit TO energy_hour_media_job_app;
