# Deployment (Hetzner)

Eingerichtet am 15.12.2026: `shopify-abo-prod` (CPX32, Nürnberg), IPv4 `78.18.7.144`, Domain `abo.brandnooz.de`. Zugang: `ssh abo` (Benutzer `admin`, Schlüssel `~/.ssh/abo_hetzner` auf Rechner B); GitHub Actions als `deploy` (`~/.ssh/abo_deploy`).

Stack: `caddy` (TLS) · `app` · `worker` · `db` (Postgres 18) · `backup`, beschrieben in `deploy/compose.yml`. Das Image baut GitHub Actions bei jedem Push auf `main` (`ghcr.io/brandnoozelen/brandnooz-sub-app`). Der Job `deploy` spielt es automatisch ein, sobald der Server eingetragen ist.

## 1. Server anlegen

Siehe `SERVER-UND-NAECHSTE-SCHRITTE.md` Abschnitt 1. Danach die IP in `.env.server` eintragen und in `~/.ssh/config`:

```
Host abo
  HostName <IPv4>
  User admin
  IdentityFile ~/.ssh/abo_hetzner
  IdentitiesOnly yes
```

## 2. Grundeinrichtung (einmalig, als root)

```
ssh -i ~/.ssh/abo_hetzner root@<IP> \
  "DEPLOY_PUBKEY='$(cat ~/.ssh/abo_deploy.pub)' ADMIN_PUBKEY='$(cat ~/.ssh/abo_hetzner.pub)' sh -s" \
  < deploy/server-setup.sh
```

Das Skript installiert Updates, unattended-upgrades, fail2ban, ufw (22/80/443) und Docker. Es legt die Benutzer `admin` (sudo) und `deploy` (nur Docker) an, sperrt den root-Login und die Passwort-Anmeldung und erstellt `/opt/shopify-abo`.

## 3. DNS

A-Record (und AAAA) von `APP_DOMAIN` auf den Server setzen, **bevor** der Stack startet. Sonst bekommt Caddy kein Zertifikat.

## 4. Stack einrichten (einmalig)

```
rsync -az deploy/ abo:/opt/shopify-abo/            # als admin; Besitzer danach deploy
ssh abo "sudo chown -R deploy:deploy /opt/shopify-abo && cd /opt/shopify-abo && sudo -u deploy sh ensure-secrets.sh"
ssh abo "sudo -u deploy nano /opt/shopify-abo/.env" # APP_DOMAIN, SHOPIFY_API_KEY/SECRET eintragen
```

Lesezugriff auf das private Image: Der Deploy-Job meldet den Server bei jedem Lauf mit dem Token des Laufs bei ghcr.io an (`packages: read`). Ein eigener Personal Access Token ist nicht nötig.

Start: `ssh abo "cd /opt/shopify-abo && sudo -u deploy docker compose up -d"`. Prüfen: `https://<APP_DOMAIN>/api/health` → `{"ok":true}`.

`ENCRYPTION_KEYS` aus `.env` zusätzlich im Passwortmanager sichern. Ohne diesen Schlüssel sind die gespeicherten Shopify-Tokens nach einer Wiederherstellung nicht mehr lesbar (nach einer Neuinstallation holt die App sie erneut).

## 5. Automatisches Deploy einschalten

GitHub → Repo → Settings → Environments → `production`:

- Variable `DEPLOY_HOST` = IPv4 oder Hostname, Variable `APP_DOMAIN` = Domain
- Secret `DEPLOY_SSH_KEY` = Inhalt von `~/.ssh/abo_deploy` (privat)
- Secret `DEPLOY_KNOWN_HOSTS` = Ausgabe von `ssh-keyscan -t ed25519 <IP>`

Ab dann gilt bei jedem Push auf `main`: Prüfung → Image → Übertragung der Stack-Dateien (ohne `.env`) → `docker compose up -d` → Health-Check. Die Migrationen laufen beim Start von `app`.

## Backups

- Täglich 22:30 UTC `pg_dump` ins Volume `backups`, 14 Tage aufbewahrt (`deploy/postgres/backup.sh`)
- Zusätzlich Hetzner-Backups des Servers (+20 %)
- Offen (Punkt 14): Kopie auf die Hetzner Storage Box per `rsync` (Cron als deploy), sobald die Box angelegt ist

Wiederherstellen: `docker compose exec -T db pg_restore -U postgres -d abo --clean --if-exists < abo-<stempel>.dump`

## Betrieb

- Logs: `docker compose logs -f app worker`
- Neustart: `docker compose restart app worker`
- Auf CPX32 hochstufen (vor A9): Hetzner Console → Rescale, etwa 1 Minute Ausfall
