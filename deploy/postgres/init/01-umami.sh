#!/bin/sh
# One database instance, two databases: Medusa's and Umami's.
#
# Runs once, on an empty data directory (Postgres' docker-entrypoint runs every
# file in /docker-entrypoint-initdb.d only when initialising). If the volume is
# already populated this file is skipped — use `forma psql` and CREATE DATABASE
# by hand in that case.
set -eu

: "${POSTGRES_USER:?POSTGRES_USER is required}"
umami_db="${UMAMI_DB:-umami}"

psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname postgres <<SQL
CREATE DATABASE "$umami_db" OWNER "$POSTGRES_USER";
SQL
