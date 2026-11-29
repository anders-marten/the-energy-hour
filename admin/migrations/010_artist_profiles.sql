ALTER TABLE energy_hour.artist
  ADD COLUMN IF NOT EXISTS subdomain text UNIQUE,
  ADD COLUMN IF NOT EXISTS tagline text,
  ADD COLUMN IF NOT EXISTS bio text,
  ADD COLUMN IF NOT EXISTS links text[] NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS accent_color text;

-- Slugs anchor published object keys. The app can set one at creation,
-- and can update profile fields without moving any existing objects.
GRANT INSERT (id, slug, name, subdomain, tagline, bio, links, accent_color),
      UPDATE (name, subdomain, tagline, bio, links, accent_color)
ON energy_hour.artist TO :"app_role";
