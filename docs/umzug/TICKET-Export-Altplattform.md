# Export der Box-Abos aus brandnooz.de für den Umzug in die Shopify-Abo-App

**Typ:** Aufgabe · **Team:** Rails (brandnooz.de) · **Sprint:** vor A9 (Umzug) · **Vorlagen:** `docs/umzug/` im Repo `brandnoozelen/brandnooz-sub-app`

## Hintergrund

Die Box-Abos werden aus der Rails-Plattform in die neue Shopify-Abo-App umgezogen. Jedes Abo wird dort zu einem Shopify-Vertrag. Abgebucht wird weiter dort, wo die Zahlungsvollmacht heute schon liegt: PayPal, Adyen oder GoCardless. Kein Kunde muss neue Zahlungsdaten eingeben.
Dafür braucht die App einen Export aller umzuziehenden Abos und eine Liste der verwendeten Editionen und Angebote.

## Aufgaben

1. **Zuordnungslisten** (zuerst, ohne Kundendaten): die beiden Abfragen aus `zuordnung.sql` ausführen und das Ergebnis als CSV liefern oder in `Zuordnung-Edition-Shopify.xlsx` eintragen.
   - Kombinationen aus Edition, Upgrade und `exclude_alcohol` mit Anzahl Abos
   - Angebote (`offers`) der Erstbestellungen mit Anzahl Abos
2. **Export-Task** (Rake o. Ä.), der zwei Dateien erzeugt, genau wie in `Export-Altplattform-Vorlage.xlsx` beschrieben:
   - `abos.csv`: eine Zeile je Abo, 77 Spalten
   - `pausen.csv`: eine Zeile je Pause (`subscription_on_hold_periods`): laufende, künftige und alle seit 1. November des Vorjahrs
3. **Probe-Export** mit etwa 50 Abos, gemischt: alle drei Zahlungsarten, Prepaid, Geschenk, gekündigt mit offener Mindestlaufzeit, pausiert, ohne Alkohol, mit Upgrade.
4. **Voll-Export** auf Abruf, mehrfach: einmal vor jeder Umzugsgruppe und einmal am Stichtag nach dem letzten Abrechnungslauf.

## Auswahl

- `status = 'running'`
- `status = 'cancelled'`, wenn `cancelled_on` in der Zukunft liegt, die Mindestlaufzeit noch offen ist (`minimum_versions_quantity > orders_count + 1`) oder das Abo wieder aktivierbar ist (`reactivation_possible?`)
- **Nicht dabei:** `withdrawn`, `ended`, brandnooz Prime (`customer_upgrades`), `campaign_subscriptions`
- Vorher `update_validity` laufen lassen, damit `exported_parcels_counter` aktuell ist.

## Besonders zu beachten

- **`next_charge_date` und `next_version_id`** werden nicht gespeichert, sondern müssen berechnet werden (wie `order_pending_version`), mit Rücksicht auf laufende Pausen.
- **Zahlungsreferenzen** stammen aus dem Profil der Erstbestellung (`orders.payment_profile_id`). Die Werte aus `provider_references` und `vault_token` kommen in getrennte Spalten:
  - PayPal: `B-…`
  - Adyen: `shopper_reference` und `storedPaymentMethodId`
  - GoCardless: `CU…` und `MD…`
    `shopper_reference` und `shopper_email` werden unverändert übernommen, auch bei importierten Altdaten.
- **Adressen** sind die am Abo gespeicherten, entschlüsselt.
- **`counted_orders`** entspricht `currently_counting_orders`: inkl. bezahlter Erstbestellung, ohne widerrufene oder stornierte Bestellungen.
- **Format:** CSV nach RFC 4180, UTF-8, Komma als Trenner. Datum `JJJJ-MM-TT`, Beträge in Cent, Wahrheitswerte `true`/`false`. Spaltennamen genau wie in der Vorlage.
- **Niemals** volle IBAN, Kartennummer, CVC oder API-Schlüssel exportieren.

## Wichtig: nichts widerrufen

Nach dem Umzug stellt die Rails-Plattform **nur die Abrechnung** der umgezogenen Abos ab dem Stichtag ein. Dabei darf nichts widerrufen werden:

- keine GoCardless-Mandate kündigen
- keine Adyen-Tokens löschen
- keine PayPal-Vereinbarungen beenden
- keine Kündigungsmails verschicken

Die App bucht mit genau diesen Vollmachten weiter ab. Das Abschalten ist ein eigenes Ticket; die Bedingung gilt aber schon für alle Tests.

## Übergabe und Datenschutz

Die Daten enthalten personenbezogene Angaben. Übergabe nur verschlüsselt, per SFTP auf den App-Server oder als verschlüsseltes ZIP mit dem Passwort auf getrenntem Weg. **Nicht per E-Mail oder Slack im Klartext.** Nach dem Import werden die Dateien gelöscht.

## Fragen, bitte mit dem Probe-Export beantworten

1. Wie sieht `provider_references` je Anbieter aus? Bitte ein Beispiel mit unkenntlich gemachten Werten.
2. Pausenzähler: Gilt die Regel „ab 1. November des Vorjahrs“ weiter, oder zählt künftig das Kalenderjahr?
3. Gibt es noch offene Überraschungsboxen (`queued_subscriber_items` mit Status pending)? Was soll mit ihnen passieren?
4. Wird `orders.ship_within_subscription_id` („Produkte im Abo mitschicken“) noch genutzt?

## Abnahme

- [ ] Zuordnungslisten (Abfrage 1 und 2) geliefert
- [ ] Der Probe-Export läuft ohne Fehler durch den Probelauf der App. Alle Pflichtfelder sind gefüllt, jede Kombination findet ihre Zuordnung.
- [ ] Die Anzahl Abos im Export stimmt mit der Anzahl in der Rails-Plattform überein, je Status und je Zahlungsart.
- [ ] Der Voll-Export lässt sich jederzeit neu erzeugen und dauert unter 30 Minuten.
- [ ] Die Fragen 1–4 sind beantwortet.

## Anhänge

- `docs/umzug/Export-Altplattform-Vorlage.xlsx`: Felder, Quellen, Regeln, Vorlage mit Beispielen
- `docs/umzug/abos-vorlage.csv`, `pausen-vorlage.csv`
- `docs/umzug/zuordnung.sql`, `Zuordnung-Edition-Shopify.xlsx`
- `docs/altplattform/ALTPLATTFORM-ABO-MODELL.md`: wie die Felder in der App verwendet werden
