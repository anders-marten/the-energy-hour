#!/usr/bin/env bash
# Applies admin/migrations as energy_hour_owner, then records completed files.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
APP_ROLE="${ADMIN_APP_ROLE:-energy_hour_admin_app}"

if [ -z "${ADMIN_OWNER_DATABASE_URL:-}" ]; then
  CA="$(mktemp)"
  trap 'rm -f "$CA"' EXIT
  python3 "$ROOT/deploy/tofu.py" output -raw stats_database_ca > "$CA"
  export PGSSLROOTCERT="$CA"
  ADMIN_OWNER_DATABASE_URL="$(python3 "$ROOT/deploy/tofu.py" output -raw stats_owner_database_url)"
fi

run_psql() {
  psql "$ADMIN_OWNER_DATABASE_URL" -q -X -v ON_ERROR_STOP=1 -v app_role="$APP_ROLE" "$@"
}

run_psql -c "CREATE SCHEMA IF NOT EXISTS energy_hour" \
  -c "CREATE TABLE IF NOT EXISTS energy_hour.schema_migrations (filename text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())"

applied="$(run_psql -At -c "SELECT filename FROM energy_hour.schema_migrations")"
for file in "$ROOT"/admin/migrations/*.sql; do
  name="$(basename "$file")"
  if grep -qxF "$name" <<<"$applied"; then
    echo "Already applied: $name"
    continue
  fi
  echo "Applying: $name"
  run_psql --single-transaction -f "$file" \
    -c "INSERT INTO energy_hour.schema_migrations(filename) VALUES ('$name')"
done
