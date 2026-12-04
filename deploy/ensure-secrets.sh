#!/bin/sh
# Fehlende Zufallswerte in .env ergänzen (Passwörter, ENCRYPTION_KEYS). Vorhandene bleiben.
# Aufruf auf dem Server: cd /opt/shopify-abo && sh ensure-secrets.sh
set -eu
ENV_FILE="${1:-.env}"
[ -f "$ENV_FILE" ] || cp .env.example "$ENV_FILE"
chmod 600 "$ENV_FILE"
rand() { head -c 32 /dev/urandom | base64 | tr -d '\n=+/' | cut -c1-40; }
for key in POSTGRES_PASSWORD ABO_OWNER_PASSWORD ABO_APP_PASSWORD ENCRYPTION_KEYS; do
  if grep -qE "^$key=.+" "$ENV_FILE"; then continue; fi
  if [ "$key" = ENCRYPTION_KEYS ]; then value="k1:$(head -c 32 /dev/urandom | base64 | tr -d '\n')"; else value="$(rand)"; fi
  if grep -qE "^$key=" "$ENV_FILE"; then
    sed -i "s|^$key=.*|$key=$value|" "$ENV_FILE"
  else
    echo "$key=$value" >> "$ENV_FILE"
  fi
  echo "gesetzt: $key"
done
