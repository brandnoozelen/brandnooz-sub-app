# Abo-App Shopify – Server & nächste Schritte

Stand 04.12.2026 · Zugangsdaten/Pfade: `.env.server` (nicht committen)

## 0. Entscheidung Repository (Len, 04.12.2026) – ersetzt Konzept Punkt 10.2

**Eigenes, getrenntes Repo** (dieser Projektordner wird das Repo) statt `apps/shopify-abo` im wawisys-Monorepo.

- Die Abo-Logik aus wawisys Phase S (Abo-Regeln, Box-Regeln, Planung, Mail-Vorlagen, Import-Felder, Portal-/Admin-Logik) wird **einmalig kopiert** und hier als eigenes Modul `abo-core` gepflegt.
- wawisys bleibt unverändert – das Herauslösen von `packages/abo-core` aus `@wawisys/db` entfällt.
- Folge: Fehler in der Abo-Logik müssen bei Bedarf in beiden Repos behoben werden; Herkunft je Datei (wawisys-Pfad + Commit) im Kopf vermerken.
- Eigene drizzle-Instanz, eigene Migrationen, eigenes CI/Deploy (GitHub Actions → ghcr.io → Server).

## 1. Server bei Hetzner

| Einstellung        | Wert                                                     | Warum                                                                                                                 |
| ------------------ | -------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| Typ                | **CPX22** (2 vCPU AMD, 4 GB, 80 GB, 16,49 €/Monat)       | reicht für app + worker + Postgres in der Entwicklung (A1–A8). Builds laufen in GitHub Actions, nicht auf dem Server. |
| Vor dem Umzug (A9) | auf **CPX32** (4 vCPU, 8 GB, 160 GB, 29,99 €) hochstufen | entspricht dem Konzept (CPX31 alt); Lasttest 8.000 Abbuchungen. Hochstufen dauert ~1 Min. Neustart.                   |
| Nicht              | CPX02 / CPX12                                            | 1–2 GB RAM: Postgres + Next.js + Worker laufen in OOM.                                                                |
| Standort           | Nürnberg (nbg1) oder Falkenstein (fsn1)                  | Daten in Deutschland                                                                                                  |
| Image              | Ubuntu 26.04 LTS                                         | ok                                                                                                                    |
| Netzwerk           | IPv4 **und** IPv6                                        | Webhooks von Shopify/Adyen/GoCardless brauchen IPv4                                                                   |
| SSH-Key            | `~/.ssh/abo_hetzner.pub` (Name in Hetzner: `abo-admin`)  |                                                                                                                       |
| Firewall           | eingehend nur 22, 80, 443                                |                                                                                                                       |
| Backups            | aktivieren (+20 %)                                       | zusätzlich pg_dump → Storage Box (Sprint A1)                                                                          |
| Volume             | erstmal nicht nötig                                      | 80/160 GB Disk reichen                                                                                                |
| Name               | `shopify-abo-prod`                                       |                                                                                                                       |

Kosten: CPX22 + Backups + IPv4 ≈ 21 €/Monat, später CPX32 ≈ 37 €/Monat (+ Storage Box).

### SSH-Schlüssel (angelegt 02.12.2026)

- `~/.ssh/abo_hetzner` – Admin-Zugang (Len)
- `~/.ssh/abo_deploy` – für GitHub Actions → Benutzer `deploy` auf dem Server; privater Schlüssel als GitHub-Secret `DEPLOY_SSH_KEY`

Nach dem Anlegen IP in `.env.server` eintragen und in `~/.ssh/config`:

```
Host abo
  HostName <IPv4>
  User admin   # nach deploy/server-setup.sh; davor einmal als root
  IdentityFile ~/.ssh/abo_hetzner
  IdentitiesOnly yes
```

### Grundeinrichtung (Sprint A1, macht Claude per SSH) – Skript `deploy/server-setup.sh`, Ablauf in `docs/DEPLOYMENT.md`

1. Updates, Zeitzone Europe/Berlin, unattended-upgrades, fail2ban
2. Benutzer `deploy` mit `abo_deploy.pub`, root-Login + Passwort-Login aus
3. Docker + Compose, Verzeichnis `/opt/shopify-abo`
4. Compose: `caddy` (TLS) · `app` · `worker` · `db` (Postgres 18) – Images aus ghcr.io
5. Backups: pg_dump + WAL → Hetzner Storage Box, Health-Check/Uptime

## 2. Domain (offen)

Subdomain festlegen, z. B. `abo.wawisys.com` (Konzept) oder `abo.brandnooz.de`.
A-Record (+ AAAA) auf die Server-IP setzen – vor dem Caddy-Start, sonst kein Zertifikat.

## 3. App in Shopify anlegen

1. **Dev Dashboard** (dev.shopify.com) in derselben Organisation wie unsere anderen Shopify-Apps → _Create app_ → Name „brandnooz Abo“.
2. **Entwicklungsshop** anlegen (Dev Dashboard → Dev stores) – für A0-Spikes und alle Tests, nie direkt in brandnooz-de testen.
3. **Lokal**: `shopify app init` bzw. `shopify app config link` im eigenen Repo (dieser Ordner) → erzeugt `shopify.app.toml` (Client ID).
4. **`shopify.app.toml`** (wird per `shopify app deploy` übertragen):
   - `application_url = https://<APP_DOMAIN>`, Redirect-URLs, `embedded = true`
   - Webhooks API-Version 2026-10: `app/uninstalled`, `subscription_contracts/create|update`, `subscription_billing_attempts/success|failure`, `orders/create`, `orders/paid`, Pflicht-DSGVO (`customers/data_request`, `customers/redact`, `shop/redact`)
   - **App Proxy**: prefix `apps`, subpath `abo` → `https://<APP_DOMAIN>/proxy`
   - **Scopes**: `read_products, write_products, write_purchase_options, read_customers, write_customers, read_orders, read_all_orders, write_orders, write_order_edits, write_discounts, read_own_subscription_contracts, write_own_subscription_contracts, read_customer_payment_methods, write_customer_payment_methods`
5. **Geschützte Zugriffe beantragen** (Dev Dashboard → App → API access):
   - Subscription-APIs (`write_own_subscription_contracts`) – Pflicht, Bearbeitung kann dauern → **sofort beantragen**
   - `write_customer_payment_methods` (für PayPal-Agreement-Import)
   - `read_all_orders` (Bestellungen älter als 60 Tage, z. B. Abgleich und Umzug)
   - Protected customer data: Name, E-Mail, Adresse, Telefon + Zweck angeben
6. **Distribution**: _Custom distribution_ → Shop `brandnooz-de.myshopify.com` → Installationslink an Shop-Owner.
   ⚠️ Die Wahl ist **endgültig**. Für Stufe 2 (App Store) braucht es später eine zweite, öffentliche App (gleicher Code, andere Client ID). Für den Entwicklungsshop zuerst installieren, für brandnooz-de erst ab A2/A3.
7. Client ID/Secret → `.env.server`, auf dem Server als `.env`, in GitHub als Secrets.

## 4. Was noch offen ist (blockierend zuerst)

| #   | Punkt                                                                                                                                                                                           | Wer                    | blockiert       |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------- | --------------- |
| 1   | Server anlegen (s. o.), IP melden                                                                                                                                                               | Len                    | A1              |
| 2   | Subdomain festlegen + DNS                                                                                                                                                                       | Len                    | A1              |
| 3   | Shopify-App im Dev Dashboard + Entwicklungsshop                                                                                                                                                 | Len                    | A0/A1           |
| 4   | Zugriff Abo-APIs + Payment Methods beantragen                                                                                                                                                   | Len                    | A0 (Vorlauf!)   |
| 5   | Shopify schriftlich: Weg B (Fremdabrechnung) ok? Gebühren auf manuelle Zahlungen? Plan (Plus?)                                                                                                  | Claudio/Simon          | A1/A5           |
| 6   | API-Zugang Adyen (API-Key, Merchant Account, Webhook-HMAC)                                                                                                                                      | Brandnooz              | A0-Echttest, A5 |
| 7   | GoCardless Access Token + Webhook-Secret                                                                                                                                                        | Brandnooz              | A0-Echttest, A5 |
| 8   | PayPal: Reference Transactions aktiv, gleiches Geschäftskonto                                                                                                                                   | Brandnooz/PayPal       | A0, A9          |
| 9   | Altplattform = eigenes Rails-System von Brandnooz: Export bauen (Ticket `docs/umzug/TICKET-Export-Altplattform.md`), Abrechnung ab Stichtag stoppen ohne Widerruf                               | Brandnooz (Rails-Team) | A9              |
| 10  | Welpenschutz a/b, Feiertage                                                                                                                                                                     | Len/Brandnooz          | A3              |
| 11  | Mails SMTP / Klaviyo                                                                                                                                                                            | Len/Brandnooz          | A4              |
| 12  | Kundenkonto-Modus klassisch/neu                                                                                                                                                                 | Brandnooz              | A6              |
| 13  | GitHub: neues Repo anlegen, Lesezugriff wawisys (Quelle für die Kopie), ghcr.io, Secrets (`DEPLOY_SSH_KEY`, `SHOPIFY_API_SECRET`, …)                                                            | Len                    | A1              |
| 14  | Hetzner Storage Box für Backups                                                                                                                                                                 | Len                    | A1              |
| 15  | AVV mit Hetzner, Adyen, GoCardless, PayPal                                                                                                                                                      | Brandnooz              | Go-live         |
| 16  | Theme: Link „Verträge hier kündigen“ → `/apps/abo/kuendigungsbutton` gut sichtbar (Footer), „Mein Abo“ → `/apps/abo` (§ 312k, ENTSCHEIDUNGEN 33)                                                | Rechner A              | A6-Abnahme      |
| 17  | Wechsel Weg B → A: was passiert mit der 0-€-Bestellung des Wechsels (ENTSCHEIDUNGEN 36)?                                                                                                        | Brandnooz              | A6 Rest         |
| 18  | Cool: Wert je Gutschein, Kollektion der Cool Boxen, Kombination mit Prime-Rabatten, Restguthaben bestehender Cool-Kunden (ENTSCHEIDUNGEN 44)                                                    | Brandnooz              | A8-Abnahme, A9  |
| 19  | Bestell-Tags: Quelle für Prime/Alkohol (Kunden-Tag oder Metafeld), Regeln in easyDHL je Tag (ENTSCHEIDUNGEN 43)                                                                                 | Brandnooz              | A8-Abnahme      |
| 20  | Umzug: Probe-Export (Ticket), Restlieferungen Prepaid, Versand im Bestandspreis?, wieder aktivierbare Kündigungen, Pausenzähler ab 1.11. oder Kalenderjahr (ENTSCHEIDUNGEN 47)                  | Brandnooz (Rails-Team) | A9-Abnahme      |
| 21  | Go-live je Kohorte: Liste der Abbuchungen eines 21. als CSV (`subscription_id`, `amount`) für den Trockenlauf, schriftliche Bestätigung Stopp zum Stichtag (`docs/betrieb/RUNBOOK-STICHTAG.md`) | Brandnooz (Rails-Team) | A10-Abnahme     |
