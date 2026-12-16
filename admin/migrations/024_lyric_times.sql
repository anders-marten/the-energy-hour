-- When each line of the lyrics is sung (AND-174): {audio, approved, lines:
-- [{text, at, unsure}]}, with `at` in seconds and null for a line without a
-- time. Written by the admin's Lyrics tab, see admin/public/lyric-times.js.
-- Only approved times may be shown to listeners.
ALTER TABLE energy_hour.track ADD COLUMN IF NOT EXISTS lyric_times jsonb;
