-- Application login roles, created in every database server (catalog and regional primaries).
-- Replicas get them through streaming replication.
-- psql variables: app_pw, admin_pw
CREATE ROLE pb_app LOGIN PASSWORD :'app_pw';
CREATE ROLE pb_admin LOGIN PASSWORD :'admin_pw';
-- pg_monitor: read pg_stat_replication, pg_stat_subscription and other statistics in full.
GRANT pg_monitor TO pb_admin;
