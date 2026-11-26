#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
export ADMIN_OWNER_DATABASE_URL="${ADMIN_OWNER_DATABASE_URL:-postgresql://postgres:local-owner-password@127.0.0.1:5434/energy_hour}"
psql "$ADMIN_OWNER_DATABASE_URL" -q -X -v ON_ERROR_STOP=1 -c "CREATE ROLE energy_hour_app LOGIN PASSWORD 'apppw'" 2>/dev/null || true
ADMIN_APP_ROLE=energy_hour_app scripts/migrate.sh
