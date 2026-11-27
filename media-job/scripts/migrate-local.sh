#!/usr/bin/env bash
# Creates the local media-job DB role and applies admin/migrations (the
# shared energy_hour schema) against admin/compose.local.yaml's Postgres.
# Run admin/compose.local.yaml up first.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
OWNER_URL="${ADMIN_OWNER_DATABASE_URL:-postgresql://postgres:local-owner-password@127.0.0.1:5434/energy_hour}"
psql "$OWNER_URL" -q -X -v ON_ERROR_STOP=1 -c "CREATE ROLE energy_hour_media_job_app LOGIN PASSWORD 'mediajobpw'" 2>/dev/null || true
ADMIN_OWNER_DATABASE_URL="$OWNER_URL" "$ROOT/admin/scripts/migrate.sh"
