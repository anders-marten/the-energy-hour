CREATE TABLE IF NOT EXISTS energy_hour.admin_user (
  id uuid PRIMARY KEY,
  email text NOT NULL UNIQUE CHECK (email <> '' AND email = lower(btrim(email))),
  passphrase_hash text NOT NULL,
  role text NOT NULL CHECK (role IN ('superadmin', 'artist'))
);

CREATE TABLE IF NOT EXISTS energy_hour.admin_membership (
  user_id uuid NOT NULL REFERENCES energy_hour.admin_user(id) ON DELETE CASCADE,
  artist_id uuid NOT NULL REFERENCES energy_hour.artist(id) ON DELETE CASCADE,
  PRIMARY KEY (user_id, artist_id)
);

-- Existing challenges and audit entries predate database-backed accounts.
ALTER TABLE energy_hour.admin_login_challenge
  ADD COLUMN IF NOT EXISTS user_id uuid REFERENCES energy_hour.admin_user(id) ON DELETE CASCADE;
ALTER TABLE energy_hour.admin_audit ADD COLUMN IF NOT EXISTS login_email_hash text;

CREATE INDEX IF NOT EXISTS admin_login_denials_by_email
  ON energy_hour.admin_audit (login_email_hash, created_at)
  WHERE action = 'login-denied' AND login_email_hash IS NOT NULL;

GRANT SELECT ON energy_hour.admin_user, energy_hour.admin_membership TO :"app_role";
