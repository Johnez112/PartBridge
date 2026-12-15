#!/bin/bash
# Init script for a regional primary (runs once, on an empty data directory).
# Creates the replication role and slot, the application roles, the catalog copy
# tables, the regional schema with row-level security, and allows replication logins.
# The entrypoint may source this file, so only `set -e` is used (no `set -u`).
set -e

REGION_LC=$(echo "$REGION_CODE" | tr '[:upper:]' '[:lower:]')
ID_START=$((REGION_NO * 1000000000 + 1))
ID_MAX=$((REGION_NO * 1000000000 + 999999999))

pb_psql() {
  psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" "$@"
}

echo "[pb-init] region $REGION_CODE (no $REGION_NO): replication role and slot ${REGION_LC}_replica"
pb_psql -v replicator_pw="$REPLICATOR_PASSWORD" -v slot="${REGION_LC}_replica" <<'EOSQL'
CREATE ROLE replicator WITH REPLICATION LOGIN PASSWORD :'replicator_pw';
SELECT pg_create_physical_replication_slot(:'slot');
EOSQL

echo "[pb-init] application roles"
pb_psql -v app_pw="$PB_APP_PASSWORD" -v admin_pw="$PB_ADMIN_PASSWORD" -f /pb-sql/roles.sql

echo "[pb-init] catalog copy tables (filled by logical replication)"
pb_psql -f /pb-sql/catalog-tables.sql

echo "[pb-init] regional schema, ids from $ID_START"
pb_psql -v region_code="$REGION_CODE" -v region_no="$REGION_NO" \
        -v id_start="$ID_START" -v id_max="$ID_MAX" -f /pb-sql/region-schema.sql

echo "[pb-init] roles, grants and row-level security"
pb_psql -f /pb-sql/region-security.sql

echo "host replication replicator all scram-sha-256" >> "$PGDATA/pg_hba.conf"
echo "[pb-init] done"
