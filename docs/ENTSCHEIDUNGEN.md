# Entscheidungen

Abweichungen vom Konzept (`docs/konzept/KONZEPT.md`) und neue Festlegungen. Neueste unten.

1. **Eigenes Repo statt wawisys-Monorepo** (04.12.2026, Len). Die Abo-Logik wird einmal kopiert (`packages/abo-core`), wawisys bleibt unverändert. Details: `SERVER-UND-NAECHSTE-SCHRITTE.md` Abschnitt 0.
2. **Altplattform = eigenes Rails-System von Brandnooz** (04.12.2026, Len). Den Export baut das Rails-Team (`docs/umzug/TICKET-Export-Altplattform.md`).
3. **Import aus wawisys erst in A9** (04.12.2026). `subscription-fields.ts` und `subscriptions.ts` aus wawisys sind für Seal, Recharge und Mollie gebaut. Unser Import liest das Rails-Format (`docs/umzug/`) und wird in A9 neu geschrieben; die Prüfung je Zeile wird übernommen.
4. **Worker im selben Image** (04.12.2026). `app` und `worker` laufen auf dem Server als zwei Container aus demselben Image. Der Worker startet über `instrumentation.ts` nur bei `RUN_WORKER=1`. So bleiben Webhooks schnell, auch wenn lange Jobs laufen.
5. **Lokal ohne Docker** (04.12.2026). Entwickelt wird gegen das lokale Homebrew-Postgres (`scripts/db-local-setup.sh`, derzeit Version 16); auf dem Server läuft Postgres 18 in Docker. Die Migrationen nutzen nichts, was es erst ab 17 gibt.
6. **Shopify ohne SDK** (04.12.2026). Session-Token-Prüfung, Token Exchange, Webhook-HMAC und GraphQL-Client sind klein und selbst geschrieben (`apps/shopify-abo/src/lib/shopify/`, mit Tests). Keine Abhängigkeit von `@shopify/shopify-api`.
7. **Offen (A0): ablaufende Offline-Tokens.** Der Token Exchange erkennt `expires_in`/`refresh_token` und warnt im Log; Refresh wird ergänzt, falls Shopify das für diese App verlangt.
8. **Datenmodell A2** (04.12.2026). Grundlage ist das Schema aus wawisys (`subscription-contracts.ts`), mit Shopify-GIDs statt eigener Artikel, Kunden und Bestellungen. Neu sind:
   - `billing_provider` (Weg A/B) und die verschlüsselte Zahlungsreferenz
   - `billing_from` als Stichtag der Kohorte. Die Datenbank verbietet, Weg B ohne Referenz freizuschalten.
   - Pausen-Zähler je Jahr, Geschenk-Abo und Welpenschutz-Einstellungen je Shop

   Adressen speichert die App nicht doppelt, sie liegen am Shopify-Vertrag.
9. **Preisstufen in Shopify** (04.12.2026). Ein Selling Plan kennt höchstens zwei Preisregeln. Möglich sind deshalb Grundrabatt plus eine Staffel oder Probezeit plus Grundrabatt. Mehr meldet die Plan-Prüfung (`sellingPlanIssues`), bevor übertragen wird. „Erste Box gratis“ = Grundrabatt 100 %, ab Lieferung 2 kein Rabatt.
10. **Prepaid in Shopify** (04.12.2026). Abgerechnet wird alle n Monate, geliefert monatlich. Geschenk-Abos enden nach dem Block (`maxCycles` 1). Prepaid für sich selbst läuft ohne Ende weiter; nach dem Block stellt die App den Vertrag auf monatlich um (A4).
11. **Kundenlöschung (`customers/redact`)** (10.12.2026). Abos im Status `ended` oder `failed` werden anonymisiert. Gelöscht werden E-Mail, Shopify-Kunde, Geschenkangaben, Kündigungsgrund, Verlaufsdetails und die lokale Kopie der Zahlungsreferenz; Abo, Zyklen und Beträge bleiben für die Buchhaltung. Beim Zahlungsanbieter wird nichts widerrufen (Regel 3). Laufende Abos (aktiv, pausiert, gekündigt mit Restlieferungen) bleiben unverändert und stehen als Warnung im Log. Shopify schickt den Webhook ohnehin erst, wenn der Kunde 6 Monate nicht bestellt hat. Kündigungen zum Abo oder mit derselben E-Mail ohne Abo werden ebenfalls anonymisiert.
12. **Inaktive Pläne** (10.12.2026). Die Selling-Plan-Gruppe bleibt in Shopify, wird aber von allen Produkten gelöst. So ist der Plan nicht kaufbar, bestehende Verträge behalten ihren Selling Plan.
