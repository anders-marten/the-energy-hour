-- Workspaces: an account signs in once and can belong to several
-- workspaces, as owner or editor in each. Every artist belongs to one
-- workspace, and the workspace's artist limit counts every saved artist,
-- published or not. A Trakks superadmin creates workspaces and sets their
-- limit (scripts/create-workspace.js); the admin itself only reads them.

CREATE TABLE IF NOT EXISTS energy_hour.workspace (
  id uuid PRIMARY KEY,
  name text NOT NULL CHECK (btrim(name) <> '' AND length(name) <= 120),
  artist_limit integer NOT NULL CHECK (artist_limit >= 0),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS energy_hour.workspace_member (
  workspace_id uuid NOT NULL REFERENCES energy_hour.workspace(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES energy_hour.admin_user(id) ON DELETE CASCADE,
  role text NOT NULL CHECK (role IN ('owner', 'editor')),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, user_id)
);
CREATE INDEX IF NOT EXISTS workspace_member_user_idx ON energy_hour.workspace_member (user_id);

-- A pending invitation. It is bound to the email address alone: it becomes
-- a membership (and the row goes) when an account with that address signs
-- up or next opens the admin.
CREATE TABLE IF NOT EXISTS energy_hour.workspace_invite (
  id uuid PRIMARY KEY,
  workspace_id uuid NOT NULL REFERENCES energy_hour.workspace(id) ON DELETE CASCADE,
  email text NOT NULL CHECK (email <> '' AND email = lower(btrim(email))),
  role text NOT NULL CHECK (role IN ('owner', 'editor')),
  invited_by uuid REFERENCES energy_hour.admin_user(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  sent_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, email)
);
CREATE INDEX IF NOT EXISTS workspace_invite_email_idx ON energy_hour.workspace_invite (email);

-- Today's artists all go into one workspace, The Energy Hour, with room
-- for two more than it has.
INSERT INTO energy_hour.workspace (id, name, artist_limit)
SELECT 'b1d0c6e2-4f3a-4c8e-9a71-5e2f0d3c7a10', 'The Energy Hour', (SELECT count(*)::int + 2 FROM energy_hour.artist)
ON CONFLICT (id) DO NOTHING;

ALTER TABLE energy_hour.artist ADD COLUMN IF NOT EXISTS workspace_id uuid REFERENCES energy_hour.workspace(id);
UPDATE energy_hour.artist SET workspace_id = 'b1d0c6e2-4f3a-4c8e-9a71-5e2f0d3c7a10' WHERE workspace_id IS NULL;
ALTER TABLE energy_hour.artist ALTER COLUMN workspace_id SET NOT NULL;
CREATE INDEX IF NOT EXISTS artist_workspace_idx ON energy_hour.artist (workspace_id);

-- Accounts that could work on an artist keep doing so, as editors of the
-- workspace. admin_membership stays until this has been deployed, and is
-- no longer read.
INSERT INTO energy_hour.workspace_member (workspace_id, user_id, role)
SELECT DISTINCT a.workspace_id, m.user_id, 'editor'
FROM energy_hour.admin_membership m JOIN energy_hour.artist a ON a.id = m.artist_id
ON CONFLICT DO NOTHING;

GRANT SELECT ON energy_hour.workspace TO :"app_role";
GRANT SELECT, INSERT ON energy_hour.workspace_member TO :"app_role";
GRANT SELECT, INSERT, UPDATE (sent_at), DELETE ON energy_hour.workspace_invite TO :"app_role";
GRANT INSERT (workspace_id) ON energy_hour.artist TO :"app_role";
-- Someone with a pending invitation creates their own account.
GRANT INSERT ON energy_hour.admin_user TO :"app_role";
