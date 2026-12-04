# Altplattform: Abo-Modell und Abbildung in der App

Die Altplattform ist das eigene Rails-System von Brandnooz. Quelle: [subscription_model.pdf](subscription_model.pdf) (55 Seiten) und [database_structure.pdf](database_structure.pdf) (371 Seiten). Beide wurden am 04.12.2026 aus `db/structure.sql` der Altplattform erzeugt (Rails 6.1, PostgreSQL, 128 Tabellen).
Die Dateien beschreiben nur Struktur und Logik, sie enthalten keine Kundendaten.
Gebraucht werden sie für **Sprint A9 (Umzug)**: Export-Format, Probelauf, Import. Außerdem helfen sie in A3/A6, wenn das bisherige Verhalten nachgebaut werden soll.

## Kernmodell `public.subscriptions` (28 Spalten)

| Altplattform                                                          | Bedeutung                                                   | In der App (Konzept §8)                                                               |
| --------------------------------------------------------------------- | ----------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| `id`                                                                  | Abo-ID alt                                                  | `legacy_id` am Vertrag, für Abgleich und Support                                      |
| `customer_id` → `customers`                                           | Kunde                                                       | Shopify-Kunde (`customerSet` nach E-Mail)                                             |
| `edition_id`, `edition_upgrade_id`                                    | Box (Edition), ggf. höherwertige Box                        | Plan bzw. Variante im Plan; das Upgrade gilt für alle folgenden Bestellungen          |
| `duration` `unlimited`/`limited`                                      | Laufzeit ohne Ende bzw. Prepaid                             | Plan-Typ: laufend bzw. Prepaid                                                        |
| `prepaid`, `number_of_contained_versions`, `exported_parcels_counter` | Prepaid: gekaufte Boxen und schon versandte                 | **Restlieferungen** = enthalten − versandt                                            |
| `minimum_versions_quantity`, `orders_count`                           | Mindestlaufzeit in Boxen, bisher erzeugte Folgebestellungen | Mindestlaufzeit und schon erfüllter Teil (die Erstbestellung zählt mit, wenn bezahlt) |
| `price_cents`, `subscriber_price_cents`, `allow_subscriber_discount`  | Preis, Abonnentenpreis                                      | Preis am Vertrag (Bestandspreis beibehalten)                                          |
| `status`                                                              | `running` / `cancelled` / `withdrawn` / `ended`             | siehe Statusabbildung                                                                 |
| `starts_on`, `ends_on`, `cancelled_on`                                | Beginn, Ende, Kündigungsdatum                               | gleichnamige Felder; `cancelled_on` in der Zukunft = gekündigt zum Termin             |
| `reason_of_cancellation`, `other_reason_text`, `cancellation_id`      | Kündigungsgrund                                             | Kündigungsgründe der App (Liste unten)                                                |
| `last_ordered_version_id`                                             | zuletzt bestellte Ausgabe                                   | Ausgangspunkt für den **nächsten Termin**                                             |
| `delivery_address_id`, `invoice_address_id`                           | Adressen (polymorph, Namen und Straße verschlüsselt)        | Liefer- und Rechnungsadresse am Shopify-Vertrag                                       |
| `order_id`, `order_item_id`                                           | Erstbestellung                                              | nur Referenz                                                                          |
| `internal_delivery`                                                   | interne Lieferung                                           | prüfen, ob für den Umzug relevant (wahrscheinlich ausschließen)                       |

### Status

| Alt                                                                    | Bedeutung             | App                                                                 |
| ---------------------------------------------------------------------- | --------------------- | ------------------------------------------------------------------- |
| `running`                                                              | aktiv                 | aktiv (Import erst als _pausiert_, Aktivierung je Kohorte)          |
| `cancelled` + `cancelled_on` in der Zukunft oder Mindestlaufzeit offen | gekündigt, läuft noch | aktiv mit Kündigung zum Termin                                      |
| `cancelled` (abgelaufen)                                               | gekündigt             | nicht umziehen (Wiederaktivierung war bis 2 Monate möglich, klären) |
| `withdrawn`                                                            | widerrufen            | nicht umziehen                                                      |
| `ended`                                                                | Prepaid aufgebraucht  | nicht umziehen                                                      |

"Aktiv" heißt in der Altplattform: `running`, oder `cancelled`, solange die Mindestlaufzeit noch nicht erreicht ist (`minimum_versions_quantity > orders_count + 1`). Ein Abo mit laufender Pause zählt dabei nicht als aktiv.

### Pausen `subscription_on_hold_periods`

`starts_on`, `ends_on`, `no_of_boxes_paused`. Prepaid-Abos lassen sich nicht pausieren.
Der Zähler „übersprungene Boxen im Jahr“ zählt in der Altplattform **ab 1. November des Vorjahrs**. Das Konzept sieht dagegen max. 2 Pausen je Kalenderjahr mit Reset am 1.1. vor → **klären, welche Zählweise beim Import gilt**.
Laufende und künftige Pausen müssen mit umziehen.

### Zahlungsart `payment_profiles`

Ein Abo hat **kein eigenes Zahlungsprofil**. Es nutzt das Profil der Erstbestellung (`orders.payment_profile_id`).

- `integration`: Anbieter (Adyen / GoCardless / PayPal)
- `vault_token`: Token für Reference Transactions (PayPal `B-…`)
- `provider_references` (Text, Struct): anbieterspezifische Referenzen, z. B. GoCardless-Mandat oder Adyen `storedPaymentMethodId`. **Format beim Export prüfen.**
- `shopper_reference`, `shopper_email`: Adyen. Bei alt importierten Datensätzen weichen sie von Kunden-ID und E-Mail ab, deshalb immer genau so übernehmen.
- `status`, `deleted_at`, `expiration_date`, `account_number_partial`, `account_holder`

### Kündigungsgründe (alt → App)

`financially_unfeasible`, `just_wanted_to_try_it`, `another_box_suited_me_better`, `not_new_products`, `less_variety_of_products`, `products`, `delivery_damage`, `payment_issues`, `other_resons` (so geschrieben!) + Freitext. Zusätzlich gibt es `"payment discrepancies"`, wenn wegen Zahlungsproblemen automatisch gekündigt wurde. Das passiert nach zwei widerrufenen oder stornierten Folgebestellungen.

## Verhalten, das die App kennen muss

- **Folgebestellung** (`order_pending_version`) wird nur angelegt, wenn das Abo aktiv ist, keine Pause läuft und eine neue Ausgabe vorliegt. Bei Prepaid muss außerdem die Erstrechnung bezahlt sein. Die Rechnung ist fällig zum späteren von „Ausgabe kündbar bis“ und heute.
- **Kündigung** respektiert die Mindestlaufzeit: `cancelled_on` wird bei Bedarf hinter die letzte Pflicht-Ausgabe geschoben, und die restlichen Pflichtbestellungen werden sofort erzeugt.
- **GoCardless**: Nach dem Anlegen geht eine SEPA-Vorabankündigung raus, mit eigener Vorlage für Prepaid.
- **Mails**: Kündigung, Zahlungsprobleme, Wiederaktivierung, SEPA-Ankündigung. Für Bestellungen mit `order.external?` wird keine Mail verschickt.
- **Überraschungsboxen** (`queued_subscriber_items`, Status `pending`/`done`) werden bei Kündigung oder Widerruf storniert. Klären, ob offene Einträge beim Umzug mitgehen.

## Nicht Teil des Umzugs

- `campaign_subscriptions`: Affiliate-Tracking
- **brandnooz Prime**: `customer_upgrades`, ein eigenes Mitgliedschaftsmodell mit Status `running`/`cancelled`, kein Box-Abo
- `orders.ship_within_subscription_id`: Produkte „im Abo mitschicken“, manuelle Verknüpfung. Klären, ob die App das braucht.

## Offen für den Export (Rails-Team Brandnooz)

1. Format von `provider_references` je Anbieter (Beispiel ohne echte Daten)
2. Der **nächste Termin** wird nicht gespeichert, sondern ergibt sich aus `last_ordered_version` und den Ausgaben (`editions`). Der Export soll ihn deshalb fertig berechnet mitliefern.
3. Pausen: Zählweise ab 1. November oder ab Kalenderjahr
4. Gekündigte Abos innerhalb von 2 Monaten (wieder aktivierbar): mit umziehen?
