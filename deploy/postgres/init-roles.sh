#!/bin/sh
# Quelle: wawisys docker/postgres/init-roles.sh (Stand 03.12.2026).
# Läuft einmal beim ersten Start mit leerem Volume (docker-entrypoint-initdb.d), als Superuser.
#
# Zwei Rollen, damit Row-Level-Security greift:
#   abo_owner  besitzt Schema und Tabellen, führt Migrationen aus (MIGRATION_DATABASE_URL)
#   abo_app    nur Lesen/Schreiben, nicht Besitzer, kein BYPASSRLS (DATABASE_URL von app/worker)
# Tabellenbesitzer umgehen RLS – deshalb verbindet die App nie als abo_owner.
set -eu

: "${ABO_OWNER_PASSWORD:?ABO_OWNER_PASSWORD fehlt}"
: "${ABO_APP_PASSWORD:?ABO_APP_PASSWORD fehlt}"

psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname postgres \
  -v owner_pw="$ABO_OWNER_PASSWORD" -v app_pw="$ABO_APP_PASSWORD" <<'SQL'
CREATE ROLE abo_owner LOGIN PASSWORD :'owner_pw';
CREATE ROLE abo_app LOGIN PASSWORD :'app_pw' NOSUPERUSER NOBYPASSRLS;
CREATE DATABASE abo OWNER abo_owner;
SQL

psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname abo <<'SQL'
GRANT USAGE ON SCHEMA public TO abo_app;
GRANT CREATE ON SCHEMA public TO abo_owner;
ALTER DEFAULT PRIVILEGES FOR ROLE abo_owner IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO abo_app;
ALTER DEFAULT PRIVILEGES FOR ROLE abo_owner IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO abo_app;
SQL
