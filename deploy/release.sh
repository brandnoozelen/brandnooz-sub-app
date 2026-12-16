#!/bin/sh
# Neue Version auf dem Server starten (aufgerufen vom Deploy-Job als Benutzer deploy):
#   sh release.sh sha-<7 Zeichen>
# 1. IMAGE_TAG dauerhaft in die .env schreiben – ein späteres `docker compose up -d` startet
#    dieselbe Version und nicht `latest`.
# 2. Image holen und App/Worker neu starten.
# 3. Nur die letzten KEEP Versionen behalten. Die Reihenfolge steht im Verlauf $HISTORY: Die
#    Images selbst taugen dafür nicht, weil der Build-Cache allen denselben Zeitstempel gibt.
#    Der Verlauf liegt außerhalb von /opt/shopify-abo, weil rsync --delete dort aufräumt.
set -eu

TAG="${1:-}"
case "$TAG" in
  sha-[0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]) ;;
  *) echo "Ungültiger Tag: '$TAG' (erwartet sha-<7 Zeichen>)" >&2; exit 1 ;;
esac

cd "$(dirname "$0")"
IMAGE="ghcr.io/brandnoozelen/brandnooz-sub-app"
KEEP="${KEEP:-3}"
HISTORY="${DEPLOY_HISTORY:-$HOME/.abo-deploys}"

if grep -q '^IMAGE_TAG=' .env; then
  sed -i "s/^IMAGE_TAG=.*/IMAGE_TAG=$TAG/" .env
else
  printf '\nIMAGE_TAG=%s\n' "$TAG" >> .env
fi
grep '^IMAGE_TAG=' .env

docker compose pull app worker
docker compose up -d --remove-orphans

# Verlauf: neuer Tag ans Ende, ältere Einträge desselben Tags (erneuter Deploy) entfernen
touch "$HISTORY"
{ grep -vx "$TAG" "$HISTORY" || true; echo "$TAG"; } | tail -n "$KEEP" > "$HISTORY.tmp"
mv "$HISTORY.tmp" "$HISTORY"

# Erst aufräumen, wenn der Verlauf voll ist – sonst fehlen frühere Versionen darin noch
if [ "$(wc -l < "$HISTORY")" -ge "$KEEP" ]; then
  docker image ls "$IMAGE" --format '{{.Tag}}' | grep '^sha-' | while read -r old; do
    grep -qx "$old" "$HISTORY" || docker rmi "$IMAGE:$old" || true
  done
fi
docker image prune -f
echo "Behalten: $(tr '\n' ' ' < "$HISTORY")"
