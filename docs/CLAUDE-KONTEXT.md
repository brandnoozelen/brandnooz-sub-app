# Gemeinsamer Claude-Kontext (Abo-App)

Stand: 16.12.2026 · Pflege: per Commit/PR, sobald ein Rechner etwas lernt, das der andere wissen muss.

Dieses Dokument ersetzt das lokale Auto-Gedächtnis von Claude Code, das nicht zwischen Rechnern
geteilt wird. Verbindlich bleiben `CLAUDE.md` (harte Regeln) und `docs/ENTSCHEIDUNGEN.md`.

Zwei Rechner arbeiten parallel: **Rechner A** am Theme (`brandnoozelen/devbrandnooz`),
**Rechner B** an dieser Abo-App. Regeln dafür:
`docs/team/ARBEITSTEILUNG.md` im Theme-Repo. Aufgaben: PPM-Tool (ppm.brandnooz.de), Space **BSAS**
(„BNZ Subscription App Shopify“) für alle Tickets zur Abo-App; neue Tickets an Kashyap Sheladiya, vorher
nach Duplikaten suchen. Im Relaunch-Space BR stehen nur die Plan-Tickets (Abo-App = BR-50, BR-61,
BR-65, BR-69, BR-71–73, BR-77, BR-80/81), dort keine neuen anlegen.

## Arbeitsweise

- Alle Antworten, Berichte und Dokumente **auf Deutsch**.
- `shopify app dev` läuft nur auf einem Rechner (Rechner B), sonst überschreiben sich die App-URLs.
- PRs und Commits mit Label/Hinweis `Rechner B`.
- Lokale Datenbank auf Rechner B: Docker-Container `abo-db` (Postgres 18, Port 5432, Volume
  `abo-db-data`), weil dort kein Homebrew-Postgres installiert ist. Rollen und Datenbanken mit
  `scripts/db-local-setup.sh`, mit `psql` als `docker exec -i abo-db psql -U postgres`.

## Stand der Sprints

- **A1–A3 fertig** und auf `main` (letzter Commit 2efc323, 11.12.2026): Grundgerüst, Datenmodell
  für Pläne und Verträge, Plan-Editor, Sync nach Shopify, Ausgaben, erster Termin mit Welpenschutz,
  Vertragsanlage, Produkt-Block.
- **A4 Abrechnung über Shopify** (14.12.2026, Rechner B): Planer, Abbuchung je Vertrag mit
  Idempotenz-Schlüssel, Ergebnis-Webhooks, Wiederholungen/Pause, `payment-ok`, Update-Mail,
  Prepaid-Umstellung, Status aus Shopify, Mail-Ausgang (Tabelle `mails`, Versand offen).
  Entscheidungen 19–23. Abnahme-Simulation mit 1.000 Abos in `packages/db/src/renewals.db.test.ts`.
  Gegen echtes Shopify noch ungetestet (Dev-Store fehlt). Branch `a4-abrechnung`, PR offen.
- **A5 Fremdabrechnung** (15.12.2026, Rechner B, Branch `a5-fremdabrechnung` auf A4): Anbieter-Module
  Adyen, GoCardless, PayPal direkt (`apps/shopify-abo/src/lib/billing/providers/`), Planer für Weg B
  mit SEPA-Vorlauf, Bestellung in Shopify nach der Zahlung (`orderCreateManualPayment`,
  `payment-ok`), Webhooks `/api/zahlung/<anbieter>/<shopId>`, Rücklastschrift → Pause,
  Einstellungsseite „Zahlungsanbieter“ (Zugänge verschlüsselt). Entscheidungen 24–29. Abnahme ohne
  Sandbox in `apps/shopify-abo/src/lib/billing/provider-billing.db.test.ts` (Antworten nachgebildet).
  Der Durchlauf in den echten Sandboxen fehlt noch (Zugänge). Offen sind auch PayPal-Vereinbarung
  über Orders v2, Adyen-Live-Präfix und SEPA-Token-Typ.
- **A6 Kundenportal** (15.12.2026, Rechner B, Branch `a6-kundenportal` auf A5): App-Proxy-Portal
  `/apps/abo` (`apps/shopify-abo/src/lib/portal/`, Route `app/proxy/[[...path]]`), Anmeldung per
  Shopify-Konto oder E-Mail-Link, Pausieren mit Jahreslimit, Kündigen mit Gründen und
  Rückhalteangeboten, Kündigungsbutton § 312k, Adresse, Zahlungsart (Weg A), Abgleich mit Shopify
  (Job `portal_sync`), DSGVO-Auskunft, Einstellungsseite „Kundenportal“. Regeln in
  `packages/abo-core/src/portal-rules.ts`, Datenbank in `packages/db/src/queries/portal.ts`
  (Migrationen 0010/0011). Entscheidungen 30–36. Abnahme mit signierten Proxy-Anfragen in
  `apps/shopify-abo/src/lib/portal/portal.db.test.ts`. Offen: Wechsel Weg B → A (Nr. 36), „Mein
  Abo“ im Kundenkonto (Rechner A, BSAS-20), Aktionen Überspringen/Intervall/Menge/Tausch.
- **A7 Admin** (15.12.2026, Rechner B, Branch `a7-admin` auf A6): Abo-Liste mit Suche, Filtern,
  Massenaktionen (Job `admin_bulk`) und CSV-Export (`app/abos`), Detail mit Verlauf und Aktionen
  (verschieben, pausieren, fortsetzen, kündigen, Wiederholung jetzt, Update-Mail Zahlungsart,
  Erstattung Weg B über Job `admin_refund`), „Kündigungen prüfen“, Kalender und Prognose (Altplattform
  getrennt), Auswertung (MRR, Abwanderung, Bindung, Gründe, Angebote), Mails (Ausgang, eigene Texte).
  Abfragen in `packages/db/src/queries/admin.ts`, Vorausschau in `packages/abo-core/src/admin-rules.ts`,
  Migrationen 0012/0013 (`mail_templates`, `refunds`). Entscheidungen 37–42. Abnahme in
  `packages/db/src/admin.db.test.ts` und `apps/shopify-abo/src/lib/admin/jobs.db.test.ts`.
  Offen: Preisänderung je Position, Intervallwechsel, Abo von Hand anlegen, Admin-Action auf Kunden-
  und Bestellseite, Erstattung bei Weg B in der Shopify-Bestellung sichtbar machen.
- **A8 Bestell-Tags und Cool** (15.12.2026, Rechner B, Branch `a8-tags-cool` auf A7): Tags für
  easyDHL (Neukunde, Prime, Alkohol, Abonnent, Geschenk, `payment-ok`) per Job `order_tags` nach
  `orders/create`, `orders/paid` und jeder Abbuchung der App; Cool-Gutscheine je Box als Rabattcode
  nur für den Käufer (Job `cool_vouchers`, Mail `cool_vouchers`). Regeln in
  `packages/abo-core/src/order-rules.ts`, Datenbank in `packages/db/src/queries/orders.ts`
  (Migrationen 0014/0015: `cool_packages`, `cool_vouchers`, `shop_settings.order_tags`/`cool`),
  App in `apps/shopify-abo/src/lib/orders/`, Seiten `app/bestell-tags`, `app/cool`.
  Entscheidungen 43–44. Abnahme in `packages/db/src/orders.db.test.ts` und
  `apps/shopify-abo/src/lib/orders/orders.db.test.ts`. Offen für Brandnooz: Wert je Gutschein,
  Kollektion der Cool Boxen, Quelle für Prime/Alkohol (Kunden-Tag oder Metafeld), Zuordnung der Tags
  zu Produkten/Services in easyDHL; Restguthaben bestehender Cool-Kunden (A9).
- **A9 Umzug** (15.12.2026, Rechner B, Branch `a9-umzug` auf A8): Seite „Umzug“ mit Zuordnung
  (Boxen → Varianten, Angebote → Pläne), Probelauf und Import des Altplattform-Exports (abos.csv,
  bis 5.000 Abos), Jobs `migration_shopify` (Kunde, PayPal-Vereinbarung, Vertrag mit `_bnz_umzug`),
  `migration_refs` (Referenzen beim Anbieter, `checkReference` je Modul), `migration_undo`;
  Aktivierung je Lauf mit Stichtag und Bestätigung, Mail `subscription_migrated`, Abgleich Datei ↔
  App. Regeln in `packages/abo-core/src/migration-rules.ts`, Datenbank in
  `packages/db/src/queries/migration.ts` (Migrationen 0016/0017), App in
  `apps/shopify-abo/src/lib/migration/`, Seite `app/umzug`. Entscheidungen 45–48. Abnahme in
  `packages/db/src/migration.db.test.ts` und `apps/shopify-abo/src/lib/migration/migration.db.test.ts`.
  Offen: Probeexport der Altplattform (Ticket), Restlieferungen Prepaid, Versandkosten im
  Bestandspreis, wieder aktivierbare Kündigungen, Pausenzähler-Regel, Adyen-Endpunkt im Sandbox-Test.
- **A10 Abgleich, Lasttest, Stichtag** (15.12.2026, Rechner B, Branch `a10-abgleich` auf A9):
  täglicher Abgleich (Job `reconcile` ab 6 Uhr, `reconcile_manual` per Knopf) App ↔ Shopify
  (Verträge, Bestellungen/`payment-ok`) ↔ GoCardless/PayPal (`lookupPayments` je Modul, Adyen ohne
  Abfrage), nur melden, Mail `reconcile_alert` an `alertEmail`; Trockenlauf (App rechnet, Vergleich
  mit CSV der Altplattform). Regeln in `packages/abo-core/src/reconcile-rules.ts`, Datenbank
  `packages/db/src/queries/reconcile.ts` (Migrationen 0018–0020), App `apps/shopify-abo/src/lib/reconcile/`,
  Seite `app/abgleich`. Lasttest `packages/db/src/lasttest.db.test.ts` (nur mit `LASTTEST=1`),
  Planer in Blöcken zu 1.000, `WORKER_CONCURRENCY`. Doku `docs/betrieb/LASTTEST.md`,
  `docs/betrieb/RUNBOOK-STICHTAG.md`. Entscheidungen 49–52. Offen: Messung Shopify-Limits und
  Webhook-Spitze am Entwicklungsshop, Betreuung erster echter 21.
- **Mail-Versand per SMTP** (16.12.2026, Rechner B, Entscheidung 55): Renderer
  `apps/shopify-abo/src/lib/mail/render.ts` (17 Mails, eigene Texte, Überspringen veralteter Mails),
  Ausgang `lib/mail/outbox.ts` (Job `mail_send`, Wiederholung mit Abstand, „failed“ im Admin erneut
  anstoßbar), SMTP `lib/mail/smtp.ts` (aus wawisys), Migration 0023. Ohne `SMTP_HOST` bleiben Mails
  „pending“. **Offen:** SMTP-Dienst wählen (Absender `info@brandnooz.de`), SPF/DKIM für brandnooz.de, Zugang in
  `/opt/shopify-abo/.env` eintragen; Klaviyo-Ereignisse später.
- **Als Nächstes:** SMTP-Zugang auf dem Server, dann Echttest der Mails mit dem Test-Abo; Abbuchung
  am 28.12. prüfen.
- DB-Tests der App: `pnpm --filter @bnz-abo/shopify-abo test:db` (wie im db-Paket nur mit `VITEST_DB=1`).
- Später: Pläne lassen sich noch nicht löschen.
- **Go-live im Shop brandnooz-de** (15./16.12.2026, Rechner B): App installiert (kein Dev-Store,
  bewusst der echte Shop, Storefront noch mit Passwort), läuft auf `https://abo.brandnooz.de`.
  Shopify nimmt keine unbefristeten Offline-Tokens mehr an: Token Exchange mit `expiring: "1"`,
  Refresh unter Sperre je Shop (Migrationen 0021/0022, Entscheidung 54). Scope
  `write_customer_payment_methods` bis zur Freigabe durch Shopify entfernt, `write_app_proxy` ergänzt.
  Bestell-Tags hinter Schalter (Standard aus, Entscheidung 53).
- **Erster Echttest** (16.12.2026): Plan „TEST monatlich (21.)“ am versteckten Produkt „TEST Abo-Box
  (nicht kaufen)“ (1,00 €, Tag `abo-app-test`, `seo.hidden`). Abo-Auswahl im Theme sichtbar, Bestellung
  #1003 mit echter Zahlung, Vertrag in Shopify und App angelegt (Webhooks → Jobs fehlerfrei). Erste
  Abbuchung durch die App am **28.12.2026 06:00** (Welpenschutz 7 Arbeitstage verschiebt den 21.12.),
  bewusst laufen lassen; danach prüfen und das Test-Abo kündigen. Webhooks werden seit 16.12. als
  verarbeitet vermerkt (`processed_at`).
- **Kündigungsbutton im Footer** (16.12.2026, BSAS-20): Menüpunkt „Verträge hier kündigen“ →
  `/apps/abo/kuendigungsbutton` im Shopify-Menü `footer` (zeigt `sections/brandnooz-footer.liquid`).
  Im Shop geprüft: Link da, Formular erscheint im Shop-Layout. „Mein Abo“ im Kundenkonto übernimmt
  Rechner A.

## Offene Punkte außerhalb des Codes

- Freigabe des geschützten Scopes `write_customer_payment_methods` durch Shopify, danach wieder in `shopify.app.toml`
- Zugriff auf die Subscription-APIs beantragen (PPM BR-34) und 9 Fragen an Shopify (BR-35)
- Hetzner Storage Box für Backup-Kopien
- Welpenschutz: Variante a oder b, Bundesland
- SMTP-Dienst für die Mails (Entscheidung 55: SMTP, Klaviyo später; Absender `info@brandnooz.de`), SPF/DKIM
- Modus der Kundenkonten
- Zugänge zu Adyen, GoCardless, PayPal

## Entscheidungen

- **Eigenes Repo** (04.12.2026) statt `apps/shopify-abo` im wawisys-Monorepo. wawisys ist nur
  Kopiervorlage (lokal im nicht versionierten Ordner `referenz/wawisys-komplett`), wird nie geändert.
  Herkunft kopierter Dateien steht im Kopfkommentar; Zuordnung in `docs/QUELLEN-WAWISYS.md`.
- **„Altplattform" = das eigene Rails-System von Brandnooz** (brandnooz.de), kein externer Betreiber.
  Export-Wünsche gehen als Ticket an das Rails-Team: `docs/umzug/TICKET-Export-Altplattform.md`.
  Die Regel „beim Umzug wird nichts widerrufen" gilt trotzdem.
- Relaunch-Szenario C (beschlossen 11.12.2026): Go-Live Shop 30.01.2027 ohne Abos; Abo-Stichtag
  21.03.2027, Prüfpunkt 15.01., Ausweichtermin 21.04.

## Server

- Hetzner `shopify-abo-prod` (CPX32, Ubuntu 26.04, Nürnberg), Domain `abo.brandnooz.de`, in Betrieb
  seit 15.12.2026. Zugang von Rechner B: `ssh abo` (Benutzer `admin`, `~/.ssh/abo_hetzner`).
  GitHub Actions meldet sich als `deploy` an (`~/.ssh/abo_deploy`, Fingerabdruck `SHA256:NKrF…9jU`).
  Schlüssel nur auf sicherem Weg auf einen anderen Rechner übertragen.
- Stack in `/opt/shopify-abo` (`deploy/compose.yml`): caddy, app, worker (`WORKER_CONCURRENCY=4`),
  db, backup. Geheimnisse nur in `/opt/shopify-abo/.env` auf dem Server, nie im Repo.
- **Deploy läuft automatisch** bei jedem Push auf `main` (seit 16.12.2026, erster Lauf 18 / `7ab49f0`):
  check → sicherheit → docker (Image `ghcr.io/brandnoozelen/brandnooz-sub-app:sha-<7>`) → deploy.
  Der Deploy-Job ruft `deploy/release.sh sha-…` auf: schreibt `IMAGE_TAG` in die `.env`, startet
  App/Worker, behält nur die Images der letzten drei Deploys (Verlauf `/home/deploy/.abo-deploys`).
  Migrationen laufen beim Start von `app`. Kein Bauen von Hand mehr nötig (Notlösung in
  `docs/DEPLOYMENT.md`).
- **Läufe verfolgen ohne Anmeldung:** Das Repo ist öffentlich, `api.github.com/repos/brandnoozelen/
brandnooz-sub-app/actions/runs?head_sha=<sha>`, Jobs unter `…/runs/<id>/jobs`, Fehlertexte unter
  `…/check-runs/<job-id>/annotations`. Grenze: 60 Abfragen pro Stunde, also selten abfragen oder
  stattdessen auf dem Server prüfen (`docker compose ps`, `journalctl -u ssh | grep deploy`).
- Behobene Stolpersteine: `test:db` der Pakete lief parallel gegen dieselbe frische `abo_test`
  (jetzt `^test:db` in `turbo.json`); Secret `DEPLOY_SSH_KEY` war nicht der private Schlüssel;
  gitleaks-Ausnahme für den Adyen-Beispielschlüssel. Details in `docs/DEPLOYMENT.md`.
- Fragt jemand nach „dem Ablauf" oder den nächsten Schritten: `docs/SERVER-UND-NAECHSTE-SCHRITTE.md`
  lesen und mit dem aktuellen Stand zeigen.
