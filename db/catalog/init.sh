#!/bin/bash
# Init script for the catalog master (runs once, on an empty data directory).
# Creates the catalog tables, the publication catalog_pub and the catalog_repl role
# that the regional primaries use to subscribe.
set -e

pb_psql() {
  psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" "$@"
}

echo "[pb-init] catalog: application roles"
pb_psql -v app_pw="$PB_APP_PASSWORD" -v admin_pw="$PB_ADMIN_PASSWORD" -f /pb-sql/roles.sql

echo "[pb-init] catalog: tables"
pb_psql -f /pb-sql/catalog-tables.sql

echo "[pb-init] catalog: foreign keys, publication and catalog_repl"
pb_psql -v catalog_repl_pw="$CATALOG_REPL_PASSWORD" -f /pb-sql/catalog-master.sql
echo "[pb-init] catalog: done"
