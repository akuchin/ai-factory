#!/bin/sh
# Creates and updates the Temporal schemas in PostgreSQL.
# The script can run many times: a second run only updates the schemas.
set -eu
: "${POSTGRES_SEEDS:?}"; : "${POSTGRES_USER:?}"; : "${SQL_PASSWORD:?}"
PORT="${DB_PORT:-5432}"
SCHEMA_DIR=/etc/temporal/schema/postgresql/v12

tool() { temporal-sql-tool --plugin postgres12 --ep "$POSTGRES_SEEDS" -u "$POSTGRES_USER" -p "$PORT" "$@"; }

for db in temporal temporal_visibility; do
  dir=temporal; [ "$db" = temporal_visibility ] && dir=visibility
  tool --db "$db" create 2>/dev/null && echo "Created database $db" || echo "Database $db exists"
  # setup-schema -v 0.0 makes the version table. It fails if the table exists, which is correct.
  tool --db "$db" setup-schema -v 0.0 2>/dev/null || true
  tool --db "$db" update-schema -d "$SCHEMA_DIR/$dir/versioned"
done
echo "Temporal schema is ready."
