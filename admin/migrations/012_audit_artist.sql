-- Artist actions (publishing an artist on trakks.org) are audited against
-- the artist, like track actions are against the track.
ALTER TABLE energy_hour.admin_audit ADD COLUMN IF NOT EXISTS artist_id uuid;
