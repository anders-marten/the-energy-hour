CREATE SCHEMA IF NOT EXISTS energy_hour;

CREATE TABLE IF NOT EXISTS energy_hour.track (
  id text PRIMARY KEY,
  title text NOT NULL,
  slug text NOT NULL UNIQUE,
  teaser text,
  story text,
  lyrics text,
  credits text,
  duration_seconds numeric,
  cover_object_key text,
  thumbnail_object_key text,
  audio_object_key text,
  status text NOT NULL CHECK (status IN ('draft','uploaded','processing','ready','published','failed')),
  featured boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  published_at timestamptz
);

CREATE TABLE IF NOT EXISTS energy_hour.track_release (
  track_id text PRIMARY KEY REFERENCES energy_hour.track(id) ON DELETE CASCADE,
  release_type text,
  release_date text,
  label text,
  isrc text,
  barcode text
);

CREATE TABLE IF NOT EXISTS energy_hour.track_link (
  track_id text NOT NULL REFERENCES energy_hour.track(id) ON DELETE CASCADE,
  platform text NOT NULL,
  url text NOT NULL,
  PRIMARY KEY (track_id, platform)
);

CREATE TABLE IF NOT EXISTS energy_hour.track_upload (
  id uuid PRIMARY KEY,
  track_id text NOT NULL REFERENCES energy_hour.track(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('audio','cover','thumbnail','lyrics')),
  object_key text NOT NULL,
  original_name text,
  content_type text,
  byte_size bigint,
  sha256 text,
  state text NOT NULL CHECK (state IN ('requested','uploaded','failed')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS energy_hour.admin_login_challenge (
  id uuid PRIMARY KEY,
  email_hash text NOT NULL,
  code_hash text NOT NULL,
  expires_at timestamptz NOT NULL,
  attempts integer NOT NULL DEFAULT 0,
  consumed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS energy_hour.admin_audit (
  id uuid PRIMARY KEY,
  action text NOT NULL,
  track_id text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS track_status_idx ON energy_hour.track(status);
CREATE INDEX IF NOT EXISTS track_published_idx ON energy_hour.track(published_at);

GRANT USAGE ON SCHEMA energy_hour TO :"app_role";
GRANT SELECT, INSERT, UPDATE, DELETE ON energy_hour.track TO :"app_role";
GRANT SELECT, INSERT, UPDATE, DELETE ON energy_hour.track_release TO :"app_role";
GRANT SELECT, INSERT, UPDATE, DELETE ON energy_hour.track_link TO :"app_role";
GRANT SELECT, INSERT, UPDATE, DELETE ON energy_hour.track_upload TO :"app_role";
GRANT SELECT, INSERT, UPDATE, DELETE ON energy_hour.admin_login_challenge TO :"app_role";
GRANT SELECT, INSERT, UPDATE, DELETE ON energy_hour.admin_audit TO :"app_role";
