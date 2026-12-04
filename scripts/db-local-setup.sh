#!/bin/sh
# Lokale Entwicklungsdatenbank ohne Docker (Homebrew-Postgres). Wiederholbar.
#   abo_owner  besitzt Tabellen, führt Migrationen aus (MIGRATION_DATABASE_URL)
#   abo_app    nur Lesen/Schreiben, kein Besitzer, kein BYPASSRLS (DATABASE_URL der App)
# Tabellenbesitzer umgehen RLS – deshalb verbindet die App nie als abo_owner.
set -eu
PSQL="psql -v ON_ERROR_STOP=1 -X -q ${PGSUPER:+-U $PGSUPER} -d postgres"

$PSQL <<'SQL'
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'abo_owner') THEN
    CREATE ROLE abo_owner LOGIN PASSWORD 'abo_owner';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'abo_app') THEN
    CREATE ROLE abo_app LOGIN PASSWORD 'abo_app' NOSUPERUSER NOBYPASSRLS;
  END IF;
END $$;
SQL

for db in abo abo_test; do
  if ! $PSQL -tAc "SELECT 1 FROM pg_database WHERE datname = '$db'" | grep -q 1; then
    $PSQL -c "CREATE DATABASE \"$db\" OWNER abo_owner"
  fi
  psql -v ON_ERROR_STOP=1 -X -q ${PGSUPER:+-U $PGSUPER} -d "$db" <<'SQL'
GRANT USAGE ON SCHEMA public TO abo_app;
GRANT CREATE ON SCHEMA public TO abo_owner;
ALTER DEFAULT PRIVILEGES FOR ROLE abo_owner IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO abo_app;
ALTER DEFAULT PRIVILEGES FOR ROLE abo_owner IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO abo_app;
SQL
done
echo "Lokale Datenbanken abo und abo_test bereit."
