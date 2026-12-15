# Gemeinsamer Claude-Kontext (Abo-App)

Stand: 15.12.2026 · Pflege: per Commit/PR, sobald ein Rechner etwas lernt, das der andere wissen muss.

Dieses Dokument ersetzt das lokale Auto-Gedächtnis von Claude Code, das nicht zwischen Rechnern
geteilt wird. Verbindlich bleiben `CLAUDE.md` (harte Regeln) und `docs/ENTSCHEIDUNGEN.md`.

Zwei Rechner arbeiten parallel: **Rechner A** am Theme (`brandnoozelen/devbrandnooz`),
**Rechner B** an dieser Abo-App. Regeln dafür:
`docs/team/ARBEITSTEILUNG.md` im Theme-Repo. Aufgaben: PPM-Tool, Space BR (Abo-App = BR-50, BR-61,
BR-65, BR-69, BR-71–73, BR-77, BR-80/81).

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
  `apps/shopify-abo/src/lib/portal/portal.db.test.ts`. Offen: Wechsel Weg B → A (Nr. 36), Link im
  Theme (Rechner A), Aktionen Überspringen/Intervall/Menge/Tausch.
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
- **Als Nächstes:** Mail-Versand, sobald SMTP/Klaviyo entschieden ist (der Anmeldelink braucht ihn,
  Link: `https://<shop>/apps/abo/anmelden?t=<token>`; eigene Texte aus `mail_templates`; Cool-Codes;
  Mail „Abo umgezogen“; interne Mails `cancellation_notification`, `customer_data_request`,
  `reconcile_alert` ohne Vorlage); Entwicklungsshop + `shopify app dev` (BSAS-19), dann Echttest.
- DB-Tests der App: `pnpm --filter @bnz-abo/shopify-abo test:db` (wie im db-Paket nur mit `VITEST_DB=1`).
- Später: Pläne lassen sich noch nicht löschen.
- **Noch nie gegen echtes Shopify getestet.** Ungeprüft: FormData der Polaris-Formulare und ob der
  Theme-Block im brandnooz-Theme funktioniert.

## Offene Punkte außerhalb des Codes

- Server-IP und Domain
- Shopify-App angelegt, client_id in `shopify.app.toml` (15.12.2026); Dev-Store fehlt noch
- Zugriff auf die Subscription-APIs beantragen (PPM BR-34) und 9 Fragen an Shopify (BR-35)
- GitHub-Secrets und Storage Box
- Welpenschutz: Variante a oder b, Bundesland
- Mails über SMTP oder Klaviyo (betrifft Willkommen, Erinnerung, Mahnung)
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

- Hetzner `shopify-abo-prod`, Ubuntu 26.04, Nürnberg/Falkenstein. Start auf CPX22, vor dem
  Kundenumzug (A9) auf CPX32 hochstufen.
- SSH-Schlüssel `~/.ssh/abo_hetzner` (Admin, Benutzer `admin`) und `~/.ssh/abo_deploy`
  (GitHub Actions, Benutzer `deploy`). Übertragung auf einen anderen Rechner nur auf sicherem Weg.
- Einrichtung: `deploy/server-setup.sh`, Ablauf in `docs/DEPLOYMENT.md`. Werte (IP, Domain) in
  `.env.server`, nicht im Repo.
- CI baut `ghcr.io/brandnoozelen/brandnooz-sub-app`. Auto-Deploy, sobald im GitHub-Environment
  `production` die Variablen `DEPLOY_HOST`/`APP_DOMAIN` und die Secrets `DEPLOY_SSH_KEY`/
  `DEPLOY_KNOWN_HOSTS` gesetzt sind.
- Fragt jemand nach „dem Ablauf" oder den nächsten Schritten: `docs/SERVER-UND-NAECHSTE-SCHRITTE.md`
  lesen und mit dem aktuellen Stand zeigen.
