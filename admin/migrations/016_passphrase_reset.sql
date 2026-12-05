-- Forgotten passphrase: a single-use link sent to the account's address.
-- Only a hash of the link's token is stored.
CREATE TABLE IF NOT EXISTS energy_hour.admin_passphrase_reset (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES energy_hour.admin_user(id) ON DELETE CASCADE,
  token_hash text NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz
);

CREATE INDEX IF NOT EXISTS admin_passphrase_reset_by_user
  ON energy_hour.admin_passphrase_reset (user_id, created_at);

-- Sessions issued before the passphrase last changed are refused, so a reset
-- signs out every other browser.
ALTER TABLE energy_hour.admin_user ADD COLUMN IF NOT EXISTS passphrase_changed_at timestamptz;

GRANT SELECT, INSERT, UPDATE, DELETE ON energy_hour.admin_passphrase_reset TO :"app_role";
GRANT UPDATE (passphrase_hash, passphrase_changed_at) ON energy_hour.admin_user TO :"app_role";
