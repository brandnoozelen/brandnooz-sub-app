# Deployment (Hetzner)

Eingerichtet am 15.12.2026: `shopify-abo-prod` (CPX32, Nürnberg), IPv4 `78.18.7.144`, Domain `abo.brandnooz.de`. Zugang: `ssh abo` (Benutzer `admin`, Schlüssel `~/.ssh/abo_hetzner` auf Rechner B); GitHub Actions als `deploy` (`~/.ssh/abo_deploy`).

Stack: `caddy` (TLS) · `app` · `worker` · `db` (Postgres 18) · `backup`, beschrieben in `deploy/compose.yml`. Das Image baut GitHub Actions bei jedem Push auf `main` (`ghcr.io/brandnoozelen/brandnooz-sub-app`), der Job `deploy` spielt es ein. Das läuft seit 16.12.2026 (Lauf 18, Commit `7ab49f0`), siehe Abschnitt 5.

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

Mail-Versand (Entscheidung 55): `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD`, `MAIL_FROM` und optional `MAIL_REPLY_TO` in `/opt/shopify-abo/.env` eintragen, dann `ssh abo "cd /opt/shopify-abo && sudo -u deploy docker compose up -d app worker"`. Der Worker meldet beim Start im Log `[mail] SMTP ok` oder den Fehler. Ohne `SMTP_HOST` bleiben Mails im Ausgang. Für die Absenderdomain SPF und DKIM des SMTP-Dienstes im DNS eintragen.

`ENCRYPTION_KEYS` aus `.env` zusätzlich im Passwortmanager sichern. Ohne diesen Schlüssel sind die gespeicherten Shopify-Tokens nach einer Wiederherstellung nicht mehr lesbar (nach einer Neuinstallation holt die App sie erneut).

## 5. Automatisches Deploy (GitHub Actions)

Workflow: `.github/workflows/ci.yml`. Bei jedem Push auf `main` laufen nacheinander:

| Job          | Inhalt                                                                                                                                                                                                                                   |
| ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `check`      | `format:check`, `lint`, `typecheck`, `test`, `build`, dann `test:db` gegen ein frisches Postgres                                                                                                                                         |
| `sicherheit` | gitleaks über die ganze Historie (`.gitleaks.toml`), `pnpm audit --prod --audit-level high`                                                                                                                                              |
| `docker`     | baut das Image und pusht es nach ghcr.io mit den Tags `sha-<7 Zeichen>` und `latest` (nur nach `check` und `sicherheit`)                                                                                                                 |
| `deploy`     | Stack-Dateien per rsync (ohne `.env`), Server bei ghcr.io anmelden, `deploy/release.sh sha-…` (Tag in die `.env`, `docker compose pull/up -d`, nur die letzten drei Images behalten), Health-Check auf `https://<APP_DOMAIN>/api/health` |

Pull Requests durchlaufen nur `check`, `sicherheit` und `docker` (ohne Push). Ein neuer Push auf denselben Branch bricht den laufenden Lauf ab (`concurrency`). Die Migrationen laufen beim Start von `app`.

### Einrichtung

GitHub → Repo → Settings → Environments → `production`:

- Variable `DEPLOY_HOST` = IPv4 oder Hostname, Variable `APP_DOMAIN` = Domain
- Secret `DEPLOY_SSH_KEY` = **kompletter** Inhalt von `~/.ssh/abo_deploy` (privat), mit den Zeilen `-----BEGIN OPENSSH PRIVATE KEY-----` und `-----END OPENSSH PRIVATE KEY-----`. Am sichersten per `pbcopy < ~/.ssh/abo_deploy` kopieren und danach die Zwischenablage überschreiben.
- Secret `DEPLOY_KNOWN_HOSTS` = Ausgabe von `ssh-keyscan -t ed25519 <IP>`

Prüfen, ob der Schlüssel passt: `ssh-keygen -lf ~/.ssh/abo_deploy.pub` muss denselben Fingerabdruck zeigen wie `ssh abo "sudo ssh-keygen -lf /home/deploy/.ssh/authorized_keys"`.

Variablen der Umgebung sind in einer `if`-Bedingung auf Job-Ebene noch leer. Deshalb hat der Job `deploy` keine Bedingung auf `vars.DEPLOY_HOST`.

### Läufe verfolgen

- Oberfläche: https://github.com/brandnoozelen/brandnooz-sub-app/actions
- Das Repo ist öffentlich, Läufe sind daher ohne Anmeldung über die API lesbar (die Logs selbst nicht):
  - Lauf zu einem Commit: `https://api.github.com/repos/brandnoozelen/brandnooz-sub-app/actions/runs?head_sha=<sha>`
  - Jobs und Schritte: `…/actions/runs/<run-id>/jobs`
  - Fehlermeldungen: `…/check-runs/<job-id>/annotations`
- Auf dem Server zeigt `sudo journalctl -u ssh | grep deploy`, ob der Runner angekommen ist. „Connection closed by authenticating user deploy“ von einer Azure-Adresse heißt: Das Secret `DEPLOY_SSH_KEY` passt nicht.
- Scheitert nur `deploy`: Lauf öffnen → „Re-run failed jobs“. Das Image wird dann nicht neu gebaut.

### Bekannte Stolpersteine (behoben)

- **`test:db` brach in CI ab** (`CREATE TYPE … already exists`): Turbo startete die DB-Tests von `@bnz-abo/db` und der App gleichzeitig gegen dieselbe frische `abo_test`, beide migrierten parallel. `turbo.json` lässt `test:db` jetzt auf `^test:db` warten. Lokal fiel es nur bei frischer Datenbank auf.
- **gitleaks** meldete den Beispiel-HMAC-Schlüssel aus der Adyen-Doku. Er steht als Ausnahme in `.gitleaks.toml`.

### Laufende Version, Rücksprung

- Welche Version läuft: `ssh abo "sudo -u deploy docker compose -f /opt/shopify-abo/compose.yml ps"` zeigt das Image mit Tag `sha-…`.
- Der Deploy-Job schreibt den Tag als `IMAGE_TAG=sha-…` in `/opt/shopify-abo/.env` (ersetzt die Zeile oder hängt sie an). Ein späteres `docker compose up -d` auf dem Server startet daher dieselbe Version und nicht `latest`.
- Auf dem Server bleiben nur die Images der letzten drei Deploys. Die Reihenfolge führt `deploy/release.sh` in `/home/deploy/.abo-deploys` (die Images selbst tragen wegen des Build-Caches alle denselben Zeitstempel). Ältere und nicht im Verlauf stehende `sha-`-Images löscht das Skript erst, wenn der Verlauf drei Einträge hat.
- Zurück auf einen früheren Stand: in der `.env` `IMAGE_TAG=sha-<alt>` eintragen, dann `ssh abo "cd /opt/shopify-abo && sudo -u deploy docker compose up -d app worker"`. Ohne erneutes Holen geht das nur zu einer der drei behaltenen Versionen (`docker image ls ghcr.io/brandnoozelen/brandnooz-sub-app`). Die Migrationen werden dabei nicht zurückgedreht. Der nächste Push auf `main` setzt den Tag wieder auf den neuen Stand.

### Notlösung: Image auf dem Server bauen

Nur wenn GitHub Actions nicht verfügbar ist (ein Build unter Emulation auf dem Mac bricht am Speicher ab):

```
git archive HEAD | ssh abo "rm -rf ~/build && mkdir -p ~/build && tar -x -C ~/build"
TAG=sha-$(git rev-parse --short=7 HEAD)
ssh abo "cd ~/build && docker build -f apps/shopify-abo/Dockerfile -t ghcr.io/brandnoozelen/brandnooz-sub-app:$TAG ."
rsync -az --exclude .env --rsync-path="sudo -u deploy rsync" deploy/ abo:/opt/shopify-abo/
ssh abo "cd /opt/shopify-abo && sudo -u deploy sed -i 's/^IMAGE_TAG=.*/IMAGE_TAG=$TAG/' .env && sudo -u deploy docker compose up -d --pull never"
```

Wie beim Deploy-Job steht der Tag danach in der `.env`. Der nächste Push auf `main` stellt wieder auf das Image aus CI um.

## Backups

- Täglich 22:30 UTC `pg_dump` ins Volume `backups`, 14 Tage aufbewahrt (`deploy/postgres/backup.sh`)
- Zusätzlich Hetzner-Backups des Servers (+20 %)
- Offen (Punkt 14): Kopie auf die Hetzner Storage Box per `rsync` (Cron als deploy), sobald die Box angelegt ist

Wiederherstellen: `docker compose exec -T db pg_restore -U postgres -d abo --clean --if-exists < abo-<stempel>.dump`

## Betrieb

- Logs: `docker compose logs -f app worker`
- Neustart: `docker compose restart app worker`
- Auf CPX32 hochstufen (vor A9): Hetzner Console → Rescale, etwa 1 Minute Ausfall
