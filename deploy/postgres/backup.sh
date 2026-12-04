#!/bin/sh
# Quelle: wawisys docker/postgres/backup.sh (Stand 03.12.2026), Namen angepasst.
# Täglicher Dump der abo-Datenbank (Dienst `backup` in deploy/compose.yml).
# Läuft einmal sofort beim Start und dann jeden Tag um BACKUP_AT_UTC (Standard 22:30 UTC).
# Wiederherstellen: pg_restore -h db -U postgres -d abo --clean --if-exists <datei>.dump
set -eu

BACKUP_DIR="${BACKUP_DIR:-/backups}"
KEEP_DAYS="${BACKUP_KEEP_DAYS:-14}"
AT="${BACKUP_AT_UTC:-22:30}"

dump() {
  stamp=$(date -u +%Y-%m-%dT%H%M%SZ)
  target="$BACKUP_DIR/abo-$stamp.dump"
  # Erst in eine Zwischendatei, damit nie ein halber Dump wie ein fertiger aussieht
  if pg_dump --format=custom --compress=6 --file="$target.part"; then
    mv "$target.part" "$target"
    echo "[backup] $(date -u +%FT%TZ) $target ($(du -h "$target" | cut -f1))"
  else
    rm -f "$target.part"
    echo "[backup] $(date -u +%FT%TZ) FEHLER: pg_dump gescheitert" >&2
  fi
  find "$BACKUP_DIR" -name 'abo-*.dump' -mtime +"$KEEP_DAYS" -delete
}

seconds_until() {
  now=$(date -u +%s)
  next=$(date -u -d "$(date -u +%F) $1" +%s 2>/dev/null || date -u -D "%Y-%m-%d %H:%M" -d "$(date -u +%F) $1" +%s)
  [ "$next" -le "$now" ] && next=$((next + 86400))
  echo $((next - now))
}

mkdir -p "$BACKUP_DIR"
until pg_isready -q; do sleep 5; done
dump
while true; do
  sleep "$(seconds_until "$AT")"
  dump
done
