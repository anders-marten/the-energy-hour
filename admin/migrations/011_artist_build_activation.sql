ALTER TABLE energy_hour.artist
  ADD COLUMN IF NOT EXISTS build_enabled boolean NOT NULL DEFAULT false;

-- Keep the existing rollout targets if their profiles already exist.
UPDATE energy_hour.artist SET build_enabled=true
WHERE slug IN ('the-energy-hour', 'hjalmar', 'funkma');

GRANT INSERT (build_enabled), UPDATE (build_enabled)
ON energy_hour.artist TO :"app_role";
