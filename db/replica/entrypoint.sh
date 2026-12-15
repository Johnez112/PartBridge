#!/bin/bash
# Entrypoint for a regional streaming replica.
# On first start it clones the primary with pg_basebackup (using the physical slot
# created by the primary's init script) and writes the standby settings. Then it runs
# postgres as a hot standby. Required env: PRIMARY_HOST, SLOT_NAME, REPLICATOR_PASSWORD.
set -e

PGDATA="${PGDATA:-/var/lib/postgresql/data}"
export PGDATA

if [ ! -s "$PGDATA/PG_VERSION" ]; then
  echo "[pb-replica] waiting for $PRIMARY_HOST"
  until pg_isready -h "$PRIMARY_HOST" -p 5432 -U replicator -q; do sleep 1; done

  mkdir -p "$PGDATA"
  chown -R postgres:postgres "$PGDATA"
  chmod 700 "$PGDATA"

  export PGPASSWORD="$REPLICATOR_PASSWORD"
  echo "[pb-replica] pg_basebackup from $PRIMARY_HOST using slot $SLOT_NAME"
  until gosu postgres pg_basebackup -h "$PRIMARY_HOST" -p 5432 -U replicator \
        -D "$PGDATA" -X stream -S "$SLOT_NAME" -R -P; do
    echo "[pb-replica] pg_basebackup failed, retrying"
    rm -rf "${PGDATA:?}"/*
    sleep 2
  done

  # Later lines win over the ones written by -R. synchronous_standby_names must be empty
  # here: pg_basebackup copied the primary's postgresql.auto.conf, and a promoted replica
  # must not wait for a standby of its own.
  cat >> "$PGDATA/postgresql.auto.conf" <<CONF
primary_conninfo = 'host=$PRIMARY_HOST port=5432 user=replicator password=$REPLICATOR_PASSWORD application_name=$SLOT_NAME'
primary_slot_name = '$SLOT_NAME'
synchronous_standby_names = ''
CONF
  chown postgres:postgres "$PGDATA/postgresql.auto.conf"
  unset PGPASSWORD
  echo "[pb-replica] base backup done"
fi

# max_prepared_transactions and max_connections must be >= the primary's values.
exec gosu postgres postgres \
  -c max_connections=200 \
  -c max_prepared_transactions=64 \
  -c max_wal_senders=10 \
  -c max_replication_slots=10 \
  -c hot_standby=on \
  -c hot_standby_feedback=on
