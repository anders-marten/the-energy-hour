-- Lets a track be created with nothing but a server-generated id, before
-- any metadata exists, so the admin UI can start an audio upload the
-- instant a file is picked (see docs/TRACK_UPLOAD_PLAN.md, "Uploadflödet").
-- title/slug are filled in afterwards via PATCH /api/tracks/:id; both stay
-- unique when set (Postgres UNIQUE allows any number of NULLs), but are no
-- longer required at the row's creation.
ALTER TABLE energy_hour.track ALTER COLUMN title DROP NOT NULL;
ALTER TABLE energy_hour.track ALTER COLUMN slug DROP NOT NULL;

-- Set only by POST /api/tracks/:id/submit (the "Publicera" button): the
-- explicit gate between "still being edited in admin" and "media-job may
-- process and publish it". Distinct from status='uploaded', which already
-- means "audio validated" and would otherwise make every validated upload
-- publicly visible the moment the next media-job pass runs.
ALTER TABLE energy_hour.track ADD COLUMN IF NOT EXISTS submitted_at timestamptz;
