<!-- Kopie aus wawisys docs/SHOPIFY-ABO-APP.md (Stand 01.12.2026). Abweichung: eigenes Repo statt wawisys-Monorepo, siehe ../SERVER-UND-NAECHSTE-SCHRITTE.md Abschnitt 0. -->

# Abo-App für Shopify – Konzept und Sprintplan

Stand 01.12.2026 · Auftrag von Len: „Die in wawisys gebaute Abo-Logik und die Anforderungen aus
dem Brandnooz-Breakdown (Excel, Blatt „Project Breakdown_30.11.26“) als **eigene Shopify-App**
entwickeln. Alle Adyen-, GoCardless- und PayPal-Kunden werden komplett in der App für den Shop
hinterlegt. Hosting auf einem eigenen Server bei Hetzner unter einer Subdomain, wie bei unseren
anderen Shopify-Apps.“

Grundlage: [ABOS.md](ABOS.md) (Phase S, Nachbau Seal Subscriptions, S1–S9 fertig) und das
Agentur-Angebot (Seal + Convex-App, 198 h). Diese App **ersetzt Seal, die Convex-App und die
Abrechnung der Altplattform**. Die Altplattform wird nach dem Umzug abgeschaltet.

Offene Entscheidungen stehen in Abschnitt 10 und kommen nach Freigabe in
[ENTSCHEIDUNGEN.md](ENTSCHEIDUNGEN.md) (CLAUDE.md Regel 9).

---

## 1. Ziel und Abgrenzung

**Ziel:** Eine Shopify-App, die alle Abos von Brandnooz (Classic-Box, Prepaid, Geschenk,
Mindestlaufzeit, Kampagnen) selbst führt und abrechnet:

- **Neue Abos** schließen Kunden im normalen Shopify-Checkout ab (Shopify Payments, PayPal).
- **Bestandsabos** (ca. 7.700) ziehen mit ihrer bisherigen Zahlungsart um: PayPal (5.080), Adyen
  und GoCardless (2.652). **Niemand muss neue Zahlungsdaten eingeben.**
- Jede Abbuchung erzeugt eine **normale Shopify-Bestellung**, die mit dem Abo verknüpft ist
  (Versand über easyDHL, Rechnung, Steuer, Berichte wie bisher).

**Zwei Ausbaustufen:**

| Stufe                      | Vertrieb                          | Inhalt                                                                           |
| -------------------------- | --------------------------------- | -------------------------------------------------------------------------------- |
| **1 – Brandnooz**          | Custom App (nur für brandnooz-de) | Alles aus diesem Dokument inkl. Fremdabrechnung Adyen/GoCardless                 |
| **2 – App Store (später)** | Öffentliche App, Shopify-Prüfung  | Stufe 1 ohne Brandnooz-Sonderteile; Fremdabrechnung nur nach Klärung mit Shopify |

Die Brandnooz-Sonderteile (Ausgaben-Wahl, Cool-Gutscheine, easyDHL-Tags) werden als
**abschaltbare Module** gebaut, damit Stufe 2 ohne Umbau möglich bleibt.

**Nicht Teil der App:** Bestellhistorie der letzten 3 Jahre (Import per Matrixify, ca. 8 h
separat), Theme-Gestaltung, Klaviyo-Kampagnen.

---

## 2. Zahlungsarten – das Herzstück

Shopify-Abos laufen über die Subscription-APIs (Selling Plans, Subscription Contracts, Billing
Cycles). Wichtig für uns (geprüft in der Shopify-Doku, 01.12.2026):

1. **Verträge ohne Zahlungsart** sind seit API 2026-04 erlaubt (`subscriptionContractAtomicCreate`
   ohne `paymentMethodId`).
2. Ein Abrechnungsversuch mit `paymentProcessingPolicy: SKIP_PAYMENT_AND_CREATE_UNPAID_ORDER`
   erzeugt eine **unbezahlte Abo-Bestellung**, die am Vertrag hängt. Die Zahlung trägt die App
   danach mit `orderCreateManualPayment` ein. (Teilbeträge setzen Shopify Plus voraus; wir buchen
   immer den vollen Betrag.)
3. **PayPal-Billing-Agreements** (B-…) lassen sich mit
   `customerPaymentMethodPaypalBillingAgreementCreate` in Shopify übernehmen.
4. **Adyen-Tokens** (`shopperReference` + `storedPaymentMethodId`) lassen sich mit
   `customerPaymentMethodRemoteCreate` (`adyenPaymentMethod`) übernehmen. Voraussetzung: Adyen ist
   als Zahlungsanbieter im Shop angebunden. Laut Shopify (Mail Simon, 01.04.) geht das nur als
   „Legacy Gateway“ über Shopify Professional Services, Kosten nach Einzelfall.
5. Abbuchungen für viele Abos auf einmal: `subscriptionBillingCycleBulkCharge` (alle fälligen
   Zyklen in einem Datumsbereich, asynchron).

### Daraus folgt: zwei Abrechnungswege in der App

| Weg                                   | Wer bucht ab?                            | Für wen                                                                                                    |
| ------------------------------------- | ---------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| **A – Shopify-Abrechnung**            | Shopify (Billing Attempt)                | Neue Abos (Karte, Apple/Google Pay, PayPal), umgezogene PayPal-Kunden, Adyen sobald als Gateway angebunden |
| **B – Fremdabrechnung durch die App** | Die App direkt bei Adyen bzw. GoCardless | GoCardless (immer), Adyen (bis Weg A möglich ist, ggf. dauerhaft)                                          |

Bei Weg B legt Shopify die Bestellung **unbezahlt** an (Punkt 2), die App bucht beim Anbieter ab
und trägt die Zahlung ein. Damit sind **alle Abos echte Shopify-Verträge**: Kunden sehen sie im
Kundenkonto, Brandnooz sieht sie im Admin, und ein späterer Wechsel auf Weg A heißt nur
„Zahlungsart am Vertrag setzen“ – kein Neuimport.

### Wer bucht ab? Empfehlung für die Übergabe (01.12., Adyen und GoCardless gehören Brandnooz)

Drei Möglichkeiten:

| Variante                                     | Bewertung                                                                                                                                                                                                                     |
| -------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **1 – Shopify bucht alles ab**               | **Geht nicht vollständig.** Shopify hat keinen GoCardless-Abo-Gateway. Adyen nur als „Legacy Gateway“ über Shopify Professional Services (Kosten und Dauer offen). Ein Start hinge an Dritten.                                |
| **2 – Die App bucht alles ab** (auch PayPal) | Möglich, aber unnötig: Neue Abos aus dem Checkout liegen ohnehin in Shopify. Shopify-Funktionen (Zahlungs-Update-Mail, Shop Pay, Wiederholungen, Erstattung im Admin) gingen für PayPal verloren.                             |
| **3 – Gemischt (Empfehlung)**                | **Jeder Kunde wird dort abgebucht, wo seine Zahlungsvollmacht heute schon liegt.** PayPal-Vereinbarung → Shopify (gleiches PayPal-Konto). Adyen-Token → App bei Adyen. SEPA-Mandat → App bei GoCardless. Neue Abos → Shopify. |

**Warum Variante 3 bei der Übergabe aus einem anderen Shop am sichersten ist:**

- **Keine Neueingabe, keine neue Zustimmung:** Das SEPA-Mandat bleibt gültig, weil Gläubiger-ID
  und Mandatsreferenz gleich bleiben. Die Adyen-Tokens bleiben im selben Brandnooz-Konto (keine
  Token-Migration, keine erneute 3-D-Secure-Abfrage). Die PayPal-Vereinbarung bleibt im selben
  PayPal-Konto.
- **Für den Kunden ändert sich nichts:** gleicher Name auf Kontoauszug und Kartenabrechnung,
  gleicher Betrag, gleicher Tag (21.).
- **Kein Warten auf Dritte:** Shopify Professional Services oder eine PAN-Migration sind für den
  Start nicht nötig. Sie bleiben eine spätere Option.
- **Alles in einer App:** Auch bei Variante 3 sind alle Abos Shopify-Verträge mit Shopify-
  Bestellungen. Brandnooz arbeitet nur in Shopify und in der App; die Altplattform wird abgeschaltet.
- **Langfristig:** Die Adyen-/GoCardless-Gruppe schrumpft (Kündigungen, Wechsel im Portal). Ob
  sich ein Umzug des Rests zu Shopify lohnt, wird später anhand Anzahl und Gebühren entschieden.

**Regeln für die Übergabe (wichtig):**

1. **Genau eine abbuchende Stelle je Abo.** Je Kohorte gibt es einen Stichtag: Die Altplattform
   bucht bis zu ihrem letzten Lauf, die App ab dem nächsten 21. Vor der Aktivierung einer Kohorte
   prüft die App, dass die Altplattform diese Abos nicht mehr abrechnet.
2. **Die Altplattform darf beim Abschalten nichts widerrufen.** Kein Kündigen der
   GoCardless-Mandate, kein Löschen oder Deaktivieren der Adyen-Tokens, kein Beenden der
   PayPal-Vereinbarungen. Nur die eigene Abrechnung stoppen. Das muss mit dem Betreiber der
   Altplattform schriftlich abgestimmt und vor jeder Kohorte stichprobenartig geprüft werden.
3. **Webhooks parallel:** Adyen und GoCardless erhalten zusätzlich die Webhook-Adressen der App.
   Die App verarbeitet nur ihre eigenen Zahlungen (Kennung in den Metadaten), die Altplattform
   nur ihre. Nach dem letzten Altlauf und dem Ende der Rücklastschriftfrist werden die alten
   Webhooks entfernt.
4. **Alte Fälle bleiben alt:** Offene Zahlungen, Mahnungen und Rücklastschriften aus der Zeit vor
   dem Stichtag bearbeitet die Altplattform zu Ende.
5. **Kundeninfo:** Eine Mail je Kohorte: „Wir haben unseren Shop umgestellt – für dich ändert sich
   nichts. Dein Abo verwaltest du jetzt hier: …“.
6. **Gebühren prüfen (Sprint A0):** Ob Shopify für Zahlungen außerhalb von Shopify Payments eine
   Transaktionsgebühr berechnet, hängt vom Shopify-Plan und der Zahlungsart ab (manuell
   eingetragene Zahlungen vs. Drittanbieter). Vor dem Start mit Shopify klären.

### Je Zahlungsart

**PayPal (5.080 Bestandskunden + neue Kunden)** → Weg A

- Voraussetzung: PayPal Express im Shop mit **demselben PayPal-Geschäftskonto** wie heute und
  freigeschalteten Reference Transactions (`shop.features.paypalExpressSubscriptionGatewayStatus`
  = `ENABLED`).
- Umzug: Billing-Agreement-ID je Kunde aus dem Export → `customerPaymentMethodPaypalBillingAgreementCreate`
  → Vertrag mit dieser Zahlungsart.
- Fallback, falls Shopify ein Agreement ablehnt: Weg B mit PayPal-API direkt (Reference
  Transaction), gleiche Schnittstelle wie Adyen/GoCardless.

**Adyen (Teil der 2.652)** → Weg B (App bucht bei Adyen), Weg A später optional

- Weg B: Die App bucht mit der Adyen-Checkout-API ab (`/payments` mit `storedPaymentMethodId`,
  `shopperReference`, `shopperInteraction: ContAuth`, `recurringProcessingModel: Subscription`).
  Ergebnis kommt sofort, Bestätigung per Adyen-Webhook (HMAC-geprüft).
- Das Adyen-Konto gehört Brandnooz (Len, 01.12.): Die App bekommt einen eigenen API-Zugang
  (API-Key mit Rolle für Zahlungen) und eine eigene Webhook-Adresse. Keine Token-Migration nötig.
- Weg A später: Sobald Shopify Adyen als Legacy Gateway anbindet, überträgt die App die Tokens mit
  `customerPaymentMethodRemoteCreate` und stellt die Verträge um (Massenaktion im Admin).
- Alternative von Shopify: PAN-Migration der Karten zu Shopify Payments (Einzelfall-Angebot).

**GoCardless / SEPA-Lastschrift (Teil der 2.652)** → Weg B

- Shopify hat keinen GoCardless-Abo-Gateway, daher bucht immer die App ab: GoCardless-API
  `payments` mit vorhandener `mandate`-ID und `charge_date` = 21.
- **SEPA-Vorlauf:** Die Zahlung wird einige Bankarbeitstage vor dem 21. angelegt. Die
  Vorabankündigung schickt GoCardless (oder die App, wenn „eigene Benachrichtigungen“ aktiv sind;
  die Erinnerungs-Mail aus wawisys S3 ist schon als SEPA-Vorabankündigung gebaut).
- Status kommt per Webhook (`confirmed` → bezahlt; `failed` → Wiederholung/Mahnung;
  `charged_back` / späte Rücklastschrift → Sperre der nächsten Lieferung, Meldung).
- Das GoCardless-Konto gehört Brandnooz (Len, 01.12.): Die Mandate sind direkt nutzbar. Die App
  bekommt einen eigenen Zugangstoken und eine eigene Webhook-Adresse.

**Neue Abos ab Start** → Weg A (Shopify Payments, PayPal). SEPA-Lastschrift für Neukunden bietet
Shopify bei Abos derzeit nicht an; prüfen in Sprint 0.

### Gemeinsame Schnittstelle (aus wawisys übernommen)

In wawisys rechnet die Planung (`planRenewals`) Zyklen aus und übergibt die Abbuchung an einen
Job (`subscription_charge`, heute Mollie). In der App wird daraus eine Schnittstelle:

```ts
interface BillingProvider {
  kind: "shopify" | "adyen" | "gocardless" | "paypal_direct";
  /** Vorlauf in Tagen (GoCardless: SEPA-Frist), damit am 21. gebucht ist */
  leadDays(cycle: Cycle): number;
  charge(cycle: Cycle, idempotencyKey: string): Promise<ChargeResult>; // pending | paid | failed
  handleWebhook(req: Request): Promise<PaymentEvent[]>;
  refund(payment: Payment, amount: Money): Promise<void>;
}
```

Wiederholungen, Mahnstufen, „nach n Fehlversuchen pausieren“ und die Zahlungs-Mails kommen
unverändert aus wawisys (S3) und gelten für alle Wege gleich.

### Zahlungsart wechseln

- **Weg A:** `customerPaymentMethodSendUpdateEmail` (Shopify schickt den Link) oder neue
  Kundenkonten.
- **Weg B → A** (z. B. GoCardless-Kunde will mit Karte zahlen): Im Portal „Zahlungsart ändern“ →
  Checkout-Link für denselben Plan, erste Lieferung 0 € (einmaliger Code). Die App übernimmt
  Termin, Pausen-Zähler und Restlieferungen in den neuen Vertrag, beendet den alten und stoppt die
  Fremdabrechnung. Das ist die Lösung, die im Agenturangebot als Notlösung stand – hier ist sie
  der normale Weg.

### Rechtliches und Sicherheit

- **Keine Kartendaten in der App.** Gespeichert werden nur Referenzen (Adyen-Token-IDs,
  GoCardless-Mandats-ID, PayPal-Agreement-ID), verschlüsselt mit secret-box aus wawisys
  (`ENCRYPTION_KEYS`, ENTSCHEIDUNGEN 98/100). PCI-Umfang bleibt minimal.
- **Shopify-Regeln zur Fremdabrechnung:** siehe „Erlaubnisse und Zugänge“ – vor dem Bau
  schriftlich klären.
- Auftragsverarbeitung (AVV): Hetzner, Adyen, GoCardless, PayPal, Shopify. Shopify-DSGVO-Webhooks
  (`customers/data_request`, `customers/redact`, `shop/redact`) sind Pflicht.
- Kündigungsbutton nach § 312k BGB ohne Login (aus wawisys S2/S4).

### Erlaubnisse und Zugänge (Stand 01.12.2026)

**Adyen – erlaubt, keine Sondererlaubnis nötig.** Brandnooz ist Händler und Kontoinhaber und
darf die eigenen gespeicherten Zahlungsarten mit jeder eigenen Integration belasten. Die App ist
technisch ein weiterer Zugang von Brandnooz.

1. Im Adyen Customer Area (Nutzer mit Recht „API-Zugänge verwalten“): Developers → API
   credentials → neuen Zugang anlegen, Rolle für Checkout-Zahlungen; Rechte für gespeicherte
   Zahlungsarten (Recurring/Tokens) mit freischalten. API-Key und Merchant-Account-Namen
   verschlüsselt in der App hinterlegen.
2. Developers → Webhooks → Standard-Webhook auf `https://abo.<domain>/webhooks/adyen` mit
   HMAC-Schlüssel (zusätzlich zum Webhook der Altplattform).
3. Abbuchung: `POST /payments` (Checkout-API) mit `shopperReference`, `storedPaymentMethodId`,
   `shopperInteraction: ContAuth`, `recurringProcessingModel: Subscription`. Händlerinitiierte
   Zahlung, keine 3-D-Secure-Abfrage.
4. Voraussetzung: Die Tokens liegen im selben Merchant Account, mit dem die App bucht, und der
   Export liefert je Kunde `shopperReference` + `storedPaymentMethodId` (alternativ per API je
   Kunde abrufbar). In Sprint A0 mit 3–5 echten Tokens im Live-Konto mit Kleinstbetrag + Erstattung
   prüfen (Testkonto kennt die Live-Tokens nicht).

**GoCardless – erlaubt, keine Sondererlaubnis nötig.** Die Mandate gehören dem Gläubiger
Brandnooz; jeder Zugang von Brandnooz kann sie belasten.

1. Im GoCardless-Dashboard (Admin): Developers → Create → Access token (Lesen/Schreiben),
   verschlüsselt in der App hinterlegen.
2. Developers → Webhook endpoint auf `https://abo.<domain>/webhooks/gocardless` mit Secret.
3. Abbuchung: `POST /payments` mit `links.mandate`, Betrag, `EUR`, `charge_date`, Metadaten
   (Abo, Zyklus) und Idempotency-Key.
4. **Einzige Erlaubnisfrage:** Die Vorabankündigung (SEPA) verschickt standardmäßig GoCardless.
   Will Brandnooz sie selbst aus der App schicken („eigene Benachrichtigungen“), muss GoCardless
   das freigeben. Empfehlung: GoCardless-Mails beibehalten.
5. Gebührenpflichtige Zusatzfunktionen (z. B. automatische Wiederholung „Success+“) sind nicht
   nötig; die App wiederholt selbst.

**Shopify – hier liegt die eigentliche Erlaubnisfrage.**

- **Zugriff auf die Abo-APIs muss beantragt werden** (geschützte Berechtigungen
  `write_own_subscription_contracts`, `write_customer_payment_methods`): App im Dev Dashboard als
  Custom-App anlegen, dann Settings → Access requests. Das gilt für jede Abo-App, auch für Seal.
  Eine im Shopify-Admin angelegte Custom App kann keine Abos.
- **Shopifys Grundmodell:** Abrechnung und Zahlungsabwicklung von Abos liegen bei Shopify. Für
  den Umzug dokumentiert Shopify aber ausdrücklich Verträge ohne Zahlungsart und unbezahlte
  Abo-Bestellungen, „die per Rechnung oder manueller Zahlung beglichen werden“. Darauf baut Weg B.
- **App Store (Stufe 2):** Apps, die selbst Zahlungen für Zahlungsanbieter abwickeln, sind im App
  Store verboten. Weg B bleibt daher eine Funktion nur der Custom App für Brandnooz.
- **Offen und schriftlich zu klären** (Claudio & Simon, vor Sprint A1): (1) Ist Weg B für die
  Custom App mit dem Zugriffsantrag vereinbar? (2) Fallen auf manuell eingetragene Zahlungen
  Transaktionsgebühren an? (3) Welcher Shopify-Plan liegt vor (Plus)?
- **Plan B**, falls Shopify Weg B ablehnt: Adyen über den Legacy-Gateway von Shopify Professional
  Services (Weg A), GoCardless-Kunden per Kampagne in den Checkout überführen (Zahlungsart
  wechseln, Anreiz), bis dahin GoCardless-Verträge ohne Shopify-Vertrag nur in der App führen.

---

## 3. Architektur und Hosting (Hetzner)

**Ja, ein eigener Server ist hier sinnvoll – sogar nötig:** Die App braucht einen dauerhaft
laufenden Planer (Abrechnung am 21. für ca. 8.000 Abos, SEPA-Vorlauf, Wiederholungen, tägliche
Prüfung), eine eigene Datenbank und Webhook-Empfänger für Shopify, Adyen, GoCardless und PayPal.
Das ersetzt die Convex-App aus dem Angebot (25–35 €/Monat, Region Irland). Daten liegen in
Deutschland.

```
                 ┌──────────────── Shopify (brandnooz-de) ────────────────┐
                 │ Checkout · Kundenkonto · Admin · Bestellungen · Flow    │
                 └──┬───────────────┬───────────────┬──────────────┬──────┘
   Theme-App-Block  │  App Proxy    │ Admin (App    │ Webhooks     │ GraphQL Admin API
   (Produktseite)   │ /apps/abo     │  Bridge)      │              │
                 ┌──▼───────────────▼───────────────▼──────────────▼──────┐
                 │ abo.<domain>  –  Hetzner Cloud (Nürnberg/Falkenstein)  │
                 │  Caddy (TLS) → app (Next.js 16)  ·  worker (Jobs/Planer) │
                 │  PostgreSQL 18 (RLS je Shop) · Backups Storage Box     │
                 └──▲──────────────────▲──────────────────▲──────────────┘
                    │ Webhooks/API      │                  │
                 Adyen            GoCardless          PayPal (Fallback)
```

| Baustein   | Inhalt                                                                                                                                 |
| ---------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `app`      | Next.js 16: eingebettetes Admin (App Bridge + Polaris-Webkomponenten), App-Proxy-Portal, Webhook-Empfänger, OAuth/Token-Exchange       |
| `worker`   | Jobs aus der Postgres-Tabelle `jobs` (wie wawisys, `SKIP LOCKED`, kein Redis): Planer stündlich, Abbuchungen, Mails, Importe, Abgleich |
| `db`       | PostgreSQL 18, Rollen wie wawisys (`…_owner` / `…_app`), RLS je `shop_id`                                                              |
| Server     | Hetzner Cloud, z. B. CPX31 (4 vCPU, 8 GB) + Volume; später DB auf eigenen Server                                                       |
| Domain     | Subdomain, z. B. `abo.wawisys.com` (Vorschlag), Portal auf der Shop-Domain unter `/apps/abo`                                           |
| Deployment | GitHub Actions baut Images (`ghcr.io`), Docker Compose auf dem Server, wie bei unseren anderen Shopify-Apps                            |
| Betrieb    | tägliche Backups (pg_dump + WAL auf Hetzner Storage Box), Uptime-Check, Fehler-Mails/Slack                                             |

Laufende Kosten ca. 20–40 €/Monat (Server, Volume, Backup), keine Seal-Lizenz, keine Convex-Kosten.

### Repository: im wawisys-Monorepo

- `packages/abo-core` (neu): **reine Abo-Logik ohne Datenbank**, herausgelöst aus `@wawisys/db`:
  `subscription-rules.ts`, `box-rules.ts`, Teile von `subscription-planning.ts`,
  `mail-template-rules.ts`, Import-Felder aus `packages/import/src/subscription-fields.ts`.
  wawisys und die Shopify-App nutzen dasselbe Paket – ein Fehler wird einmal behoben.
- `apps/shopify-abo` (neu): die App.
- Datenbank-Schema der App in `@wawisys/db` unter `src/schema/shopify-abo/` mit eigenem
  Migrationsordner und eigener Datenbank (Regel 8: eine drizzle-Instanz). Zugriff nur über
  `withShop(db, shopId, …)` analog `withTenant` (Regel 1).
- `extensions/` in `apps/shopify-abo`: Theme-App-Extension, optional Customer-Account- und
  Admin-Action-Extension, `shopify.app.toml`.

---

## 4. Was wir aus wawisys übernehmen

Phase S hat rund 23.000 Zeilen inkl. Tests. Übernahme nach Art:

| wawisys                                                                                                                                                                                                    | In der App                               | Übernahme                                                                                       |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------- | ----------------------------------------------------------------------------------------------- |
| `subscription-rules.ts` (Intervalle, feste Termine + Stichtag, Rabattstaffeln, Prepaid `after: continue/end`, Probezeit, Geschenk, Mindestlaufzeit, Kündigungsfrist, Bindungsangebote, Gutscheine) + Tests | `abo-core`                               | **1:1**                                                                                         |
| `box-rules.ts` (kuratierte / selbst zusammengestellte Boxen)                                                                                                                                               | `abo-core`                               | 1:1                                                                                             |
| Schema `subscription-contracts.ts` (Pläne, Verträge, Zeilen, Zyklen, Ereignisse, Kündigungen, Portal-Tokens)                                                                                               | Schema `shopify-abo`                     | angepasst: `shop_id` statt `tenant_id`, Shopify-GIDs, Zahlungsweg                               |
| `subscription-renewals.ts` (Planer, Zyklen, Wiederholungen, Prepaid-Ende, Geschenke)                                                                                                                       | Planer der App                           | **umgebaut**: Bestellung entsteht in Shopify statt in wawisys, Abbuchung über `BillingProvider` |
| `subscription-portal.ts` (Pausieren, Überspringen, Verschieben, Adresse, Intervall, Menge, Tausch, Kündigen mit Gründen/Angeboten, Magic Link)                                                             | App-Proxy-Portal                         | Logik übernommen, Schreibzugriffe gehen an die Shopify-API                                      |
| `subscription-admin.ts`, `subscription-planning.ts` (Liste, Filter, Massenaktionen, Kalender, Prognose)                                                                                                    | Admin-Seiten                             | Abfragen übernommen, Oberfläche neu in Polaris                                                  |
| Auswertung (MRR, Abwanderung, Kohorten, Kündigungsgründe, S9)                                                                                                                                              | Admin „Auswertung“                       | übernommen                                                                                      |
| `subscription-mail.ts` + Mail-Vorlagen mit Platzhaltern (S9)                                                                                                                                               | Mails der App (SMTP oder Klaviyo-Events) | übernommen                                                                                      |
| `subscription-import.ts` + `subscription-fields.ts` (CSV-Umzug, max. 5.000 Zeilen, Probelauf)                                                                                                              | Umzug Altplattform                       | erweitert um Altplattform-Format und Zahlungsreferenzen                                         |
| Job-Worker, Webhook-Zustellung, secret-box, Rate-Limit                                                                                                                                                     | `worker`, Sicherheit                     | übernommen                                                                                      |
| Mollie-Abbuchung, Lager, Rechnungen, Storefront-Widget                                                                                                                                                     | –                                        | **entfällt** (Shopify übernimmt)                                                                |

Grob: **ca. 50–60 % der Logik direkt nutzbar**, die Oberflächen und die Shopify-Anbindung sind neu.

---

## 5. Anforderungen aus dem Breakdown → Umsetzung

| Anforderung (Excel)                                                                          | Umsetzung in der App                                                                                                                                                                 | Basis wawisys                                             |
| -------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------- |
| Abrechnung immer am 21. für die Box des Folgemonats                                          | Selling Plan mit Anchor `MONTHDAY 21`; App-Planer bucht am 21. (Bulk Charge bzw. Weg B)                                                                                              | `FixedSchedule`                                           |
| Welpenschutz: mind. 7 Werktage zwischen Erstbestellung und nächster Abbuchung                | Regel in `abo-core`: Werktage + Feiertagskalender (Bundesland einstellbar); erster Termin wird bei Vertragsanlage gesetzt                                                            | `firstFixedDelivery` (heute Kalendertage) → **erweitern** |
| Pausen-Zähler: max. 2 je Kalenderjahr, Reset 1.1., danach Pause-Knopf weg + Hinweis          | Plan-Einstellung `pauseLimitPerYear`, Zähler am Vertrag, Bestand aus der Altplattform beim Import                                                                                    | `pauseSubscription` → **erweitern**                       |
| Pause verschiebt die nächste Box um einen Monat                                              | Portal-Aktion Pause mit fester Dauer 1 Zyklus                                                                                                                                        | vorhanden                                                 |
| Überspringen/Verschieben für Kunden aus                                                      | Erlaubte Kundenaktionen je Shop                                                                                                                                                      | `CUSTOMER_ACTIONS`                                        |
| Monatlich, Prepaid 3/6/12 für sich, Prepaid 3/6/12 als Geschenk, Kampagnen-Pläne             | Abo-Pläne in der App → Selling-Plan-Gruppen in Shopify                                                                                                                               | S1/S7                                                     |
| Prepaid für sich → danach monatlich, gleicher Vertrag, gleiche Zahlungsart                   | `prepaid.after = "continue"`: App ändert Abrechnungsintervall und Preis per Vertragsentwurf                                                                                          | vorhanden                                                 |
| Geschenk-Prepaid endet nach der letzten Box                                                  | `prepaid.after = "end"`, Geschenkdaten am Vertrag                                                                                                                                    | vorhanden                                                 |
| Mindestlaufzeit 2/3/6/12 Monate, Kündigung gesperrt, Pause in der Laufzeit ausgeblendet      | `minCycles` am Selling Plan + Sperre im Portal                                                                                                                                       | `minimumTermMonths`, `cancellationEffectiveAfter`         |
| Erste Box gratis / erste 1–2 Boxen x % günstiger                                             | Rabattstaffel; in Shopify Preisregeln am Plan bzw. Zyklus-Anpassung durch die App                                                                                                    | `discountSteps`                                           |
| Gratisbox zur ersten Bestellung (Kampagne)                                                   | Nach `orders/create`: Bestellung per Order-Edit um 0-€-Artikel ergänzen, Tag für Lager                                                                                               | `PlanGift`                                                |
| Startausgabe wählen (laufende oder nächste, Verkaufsfenster 15.–15.) inkl. Lieferzeit        | Modul „Ausgaben“: Ausgaben mit Verkaufsfenster; Auswahl im Produkt-Block als Zeilen-Eigenschaft; erster Abrechnungstermin direkt richtig gesetzt (kein Nachkorrigieren wie bei Seal) | `initialSchedule` + **neu**                               |
| easyDHL-Tags: Neukunde, Prime, Alkohol, Abonnent, Geschenk, Gratisbox, `payment-ok`          | Modul „Bestell-Tags“: Regeln je Shop, Prime/Alkohol aus Kunden-Tags/-Metafeldern, `payment-ok` sobald bezahlt (Weg A sofort, Weg B nach Bestätigung durch Adyen/GoCardless)          | **neu**                                                   |
| Cool-Pakete (2/3/4 Boxen) + Gutscheine (je Box 1 Code, an Kunde gebunden, einmalig, 3 Jahre) | Modul „Cool“: nach Kauf `discountCodeBasicCreate` mit Kundenauswahl, Ablaufdatum; Mail über Klaviyo-Event                                                                            | **neu**                                                   |
| Bestandsabos importieren (5.000er-Dateien, Abgleich)                                         | Umzugs-Assistent mit Probelauf, Kohorten, Abgleichbericht                                                                                                                            | S9-Umzug                                                  |
| PayPal-Kunden ohne Aktion weiter abbuchen                                                    | Weg A mit Billing-Agreement-Import                                                                                                                                                   | **neu**                                                   |
| Adyen/GoCardless-Kunden                                                                      | Weg B: komplett in der App, **ohne Altplattform**                                                                                                                                    | **neu**                                                   |
| Täglicher Abgleich und Warnungen                                                             | Job „Abgleich“: Bestellungen ohne Zahlung nach n Tagen, offene Zyklen, Abweichungen zum Zahlungsanbieter                                                                             | **neu**                                                   |
| Bestellhistorie 3 Jahre                                                                      | Nicht in der App – Matrixify                                                                                                                                                         | –                                                         |

**Durch den eigenen Ansatz entfallen** aus dem Angebot: Seal-Einrichtung, Convex-App,
„Startausgabe“-Nachkorrektur über die Seal-API, die 0-€-Entwurfsbestellungen, die Anbindung der
Altplattform (Webhooks, `payment-ok` durch die Altplattform) und der spätere zweite Import der
Adyen/GoCardless-Kunden.

---

## 6. Ablauf der Abrechnung am 21. (Beispiel)

1. **ab 14.:** Planer legt die Zyklen für den 21. an (wie wawisys S3) und verschickt die
   Erinnerung bzw. SEPA-Vorabankündigung.
2. **ca. 5 Bankarbeitstage vorher:** GoCardless-Zahlungen mit `charge_date` 21. anlegen.
3. **21., früh:** Weg A: `subscriptionBillingCycleBulkCharge` für alle Shopify-Zyklen des Tages.
   Weg B: Billing Attempt mit `SKIP_PAYMENT_AND_CREATE_UNPAID_ORDER` → unbezahlte Bestellung;
   Adyen wird sofort belastet, GoCardless läuft schon.
4. **Ergebnisse:** Webhooks `subscription_billing_attempts/success|failure` bzw. Adyen-/GoCardless-
   Webhooks → Zahlung eintragen (`orderCreateManualPayment`), Tag `payment-ok`, Zyklus „bezahlt“.
   Fehlschlag → Wiederholungsplan (z. B. +3, +7 Tage), Mahn-Mail, Bestellung bleibt gesperrt.
5. **easyDHL** erstellt Labels nur für Bestellungen mit `payment-ok`.
6. **Täglich:** Abgleich und Warnungen an die benannte Person bei Brandnooz.

Alle Schritte sind idempotent (Schlüssel je Vertrag + Zyklus), damit ein Neustart nie doppelt
abbucht.

---

## 7. Oberflächen

- **Produktseite:** Theme-App-Block „Abo-Auswahl“ (Einmalkauf/Abo, Plan, Ersparnis, Geschenk-
  Option mit Empfänger, Ausgaben-Wahl). Gestaltung über Theme-Einstellungen, ohne feste Farben.
- **Kundenportal:** App Proxy unter `shop-domain/apps/abo` – funktioniert mit klassischen und neuen
  Kundenkonten, Anmeldung über das Shopify-Konto (`logged_in_customer_id`) oder Magic Link aus
  wawisys. Später zusätzlich als Customer-Account-Extension.
- **Admin:** eingebettete App: Übersicht/Kennzahlen, Abos (Liste, Filter, Detail, Verlauf,
  Massenaktionen), Kalender und Prognose, Pläne, Ausgaben, Cool-Pakete, Bestell-Tag-Regeln,
  Mails, Zahlungsanbieter (Zugänge Adyen/GoCardless/PayPal), Umzug, Abgleich, Einstellungen.
- **Mails:** Vorlagen aus wawisys; Versand per SMTP oder als Klaviyo-Event (Brandnooz nutzt
  Klaviyo) – je Mail einstellbar.

---

## 8. Umzug der Bestandskunden

1. **Export der Altplattform** je Abonnent: Plan, Geschenk-Flag, Restlieferungen, nächster
   Termin, Abo-ID alt, Zahlungsart, Referenz (PayPal `B-…`, Adyen `shopperReference` +
   `storedPaymentMethodId`, GoCardless `mandate`-ID), Pausen dieses Jahr, Adressen.
2. **Probelauf** in der App: Prüfung jeder Zeile (Pflichtfelder, Plan bekannt, Referenz gültig –
   bei GoCardless/Adyen per API-Abfrage), Bericht mit Fehlern. Nichts wird geschrieben.
3. **Import als „pausiert“** in Dateien bis 5.000 Zeilen: Kunde anlegen/finden (`customerSet`),
   Zahlungsart anlegen (PayPal in Shopify; Adyen/GoCardless als Referenz in der App), Vertrag
   anlegen mit nächstem Termin und Restlieferungen.
4. **Aktivierung je Kohorte** (z. B. erst 100 interne/freundliche Kunden, dann PayPal, dann
   GoCardless, dann Adyen) mit Abgleich vor jeder Kohorte.
5. **Stichtag:** Boxen aus dem letzten Lauf der Altplattform verschickt noch die Altplattform;
   ab dem nächsten 21. bucht nur noch die App. Danach Altplattform abschalten.
6. **Erster Lauf mit Probebetrieb:** Am 21. vor dem Stichtag rechnet die App im „Trockenmodus“
   (Zyklen und Beträge, keine Abbuchung) und vergleicht mit der Altplattform.

Kein Umzug im November/Dezember (Adventskalender-Saison) – Ziel: ein 21. im ersten Quartal 2027.

---

## 9. Sprintplan

Schätzung für ein Entwicklerteam mit Claude Code, Erfahrung aus unseren Shopify-Apps und
wawisys Phase S (S1–S9 in ca. 6 Arbeitstagen). Shopify-Teile brauchen mehr Testzeit am
Entwicklungsshop als reine wawisys-Sprints.

### Sprint A0 – Klärung und Spikes (9–14 h)

- Entwicklungsshop + Partner-App, PayPal-Sandbox mit Reference Transactions, Adyen- und
  GoCardless-Testkonten.
- Spikes: Vertrag ohne Zahlungsart + unbezahlte Abo-Bestellung + `orderCreateManualPayment`;
  Anchor 21 mit Bulk Charge; PayPal-Agreement-Import; Prepaid-Verhalten (Lieferaufträge) mit easyDHL.
- Antrag Zugriff auf die Abo-APIs (Dev Dashboard → Access requests).
- Echttest je 3–5 Adyen-Tokens und GoCardless-Mandate im Live-Konto (Kleinstbetrag + Erstattung).
- Klärung: Shopify (Fremdabrechnung schriftlich, Transaktionsgebühren, Plus-Plan?), Brandnooz (API-Zugänge
  Adyen und GoCardless, Kundenkonto-Modus, Welpenschutz-Regel, Feiertage), Betreiber der
  Altplattform (Abrechnung stoppen ohne Mandate/Tokens/PayPal-Vereinbarungen zu widerrufen).
- Entscheidungen aus Abschnitt 10 in ENTSCHEIDUNGEN.md.
- **Abnahme:** Spike-Bericht, alle Voraussetzungen grün oder mit Plan B.

### Sprint A1 – Fundament (12–16 h)

- `packages/abo-core` aus `@wawisys/db` herauslösen; wawisys bleibt grün (lint, typecheck, test, test:db).
- `apps/shopify-abo`: Next.js 16, `shopify.app.toml`, Token Exchange, Sitzungen, App Bridge,
  Polaris-Webkomponenten, Webhook-Empfänger (HMAC, Idempotenz über `X-Shopify-Webhook-Id`),
  DSGVO-Webhooks, `app/uninstalled`.
- Hetzner: Server, Caddy, Compose (app, worker, db), CI-Images, Backups, Health-Check.
- **Abnahme:** App im Entwicklungsshop installierbar, läuft auf `abo.<domain>`.

### Sprint A2 – Datenmodell und Abo-Pläne (12–16 h)

- Schema `shopify-abo` mit RLS je Shop (Test prüft RLS wie in wawisys).
- Plan-Editor (Zod-Schema aus wawisys `einstellungen/abos/schema.ts`), Plan-Prüfung `planIssues`.
- Sync Plan → `sellingPlanGroupCreate/Update` (Anchor, Stichtag, min/max Zyklen, Preisregeln),
  Produkte zuordnen.
- **Abnahme:** Alle Brandnooz-Pläne (monatlich, Prepaid 3/6/12 selbst/Geschenk, Mindestlaufzeit,
  Kampagne) im Checkout kaufbar.

### Sprint A3 – Produkt-Block, Abschluss, Ausgaben (12–16 h)

- Theme-App-Block (Abo-Auswahl, Geschenk, Ausgaben-Wahl).
- Modul „Ausgaben“ (Verkaufsfenster, Lieferzeit).
- `subscription_contracts/create` → Vertrag in der App, erster Termin mit Welpenschutz und
  Ausgabe, Gratisbox per Order-Edit, Willkommens-Mail.
- **Abnahme:** Kauf mit „nächste Ausgabe“ → erster Termin einen Monat später, keine Doppelzahlung.

### Sprint A4 – Abrechnung über Shopify (16–22 h)

- Planer aus `subscription-renewals.ts` portieren: Zyklen, Erinnerungen, Bulk Charge am 21.,
  Ergebnis-Webhooks, Wiederholungen und Mahnstufen, `payment-ok`.
- Prepaid-Ende (weiter monatlich / Ende), Rabattstaffel je Zyklus, Mindestlaufzeit.
- Zahlungsart aktualisieren (Update-Mail).
- **Abnahme:** Simulierter Monat mit 1.000 Test-Abos im Entwicklungsshop ohne Doppelbuchung.

### Sprint A5 – Fremdabrechnung Adyen, GoCardless, PayPal direkt (18–26 h)

- `BillingProvider`-Schnittstelle; Adyen (Zahlung, Webhook HMAC, Erstattung), GoCardless
  (Zahlung mit `charge_date`, Webhook-Signatur, Fehlschläge, Rücklastschriften, Wiederholung),
  PayPal direkt als Fallback.
- Unbezahlte Abo-Bestellung → Abbuchung → `orderCreateManualPayment` → `payment-ok`.
- Zugangsdaten verschlüsselt (secret-box), Einstellungsseite „Zahlungsanbieter“.
- **Abnahme:** Durchlauf je Anbieter in der Sandbox inkl. Fehlschlag und Rücklastschrift.

### Sprint A6 – Kundenportal (16–22 h)

- App-Proxy-Portal mit Anmeldung über Shopify-Konto und Magic Link.
- Pause mit Jahreszähler und Hinweistext, Adresse, Kündigen nach § 312k mit Gründen und
  Angeboten (S6), Sperren bei Mindestlaufzeit/Prepaid, Geschenk-Abos.
- Zahlungsart wechseln (Weg A per Update-Mail, Weg B → A per Checkout-Link).
- **Abnahme:** Alle Aktionen auf dem Handy (Touch-Ziele ≥ 44 px), Texte deutsch.

### Sprint A7 – Admin (14–18 h)

- Abo-Liste, Filter, Detail mit Verlauf, Aktionen, Massenaktionen, Kalender, Prognose,
  Auswertung (MRR, Abwanderung, Kündigungsgründe), Mail-Vorlagen, Export.
- Optional: Admin-Action auf Kunden- und Bestellseite („Abo öffnen“).
- **Abnahme:** Kundenservice kann jeden Fall aus dem Breakdown im Admin lösen.

### Sprint A8 – Brandnooz-Module: Bestell-Tags und Cool (12–16 h)

- Bestell-Tag-Regeln für easyDHL (Neukunde, Prime, Alkohol, Abonnent, Geschenk, Gratisbox, `payment-ok`).
- Cool-Pakete: Gutscheine je gekaufter Box (`discountCodeBasicCreate`, Kunde, einmalig, 3 Jahre),
  Klaviyo-Event für die Mail, Übersicht im Admin.
- **Abnahme:** easyDHL wählt anhand der Tags das richtige Produkt; Gutschein nur für den Käufer einlösbar.

### Sprint A9 – Umzug Bestandskunden (20–28 h)

- Umzugs-Assistent: Altplattform-Format, Probelauf mit Prüfung der Zahlungsreferenzen, Import in
  5.000er-Dateien als „pausiert“, PayPal-Agreement-Import, Adyen/GoCardless-Referenzen,
  Pausen-Zähler, Restlieferungen, Kohorten aktivieren, Abgleichbericht, Rückgängig je Kohorte.
- **Abnahme:** Vollständiger Probeimport mit Echtdaten-Export im Entwicklungsshop, Zahlen stimmen.

### Sprint A10 – Abgleich, Lasttest, Go-live (12–16 h)

- Täglicher Abgleich (App ↔ Shopify ↔ Adyen/GoCardless/PayPal) und Warnungen.
- Lasttest 8.000 Abbuchungen (Rate-Limits, Bulk Charge, Webhook-Spitzen).
- Trockenlauf an einem 21., Stichtag-Ablauf (Runbook), Betreuung beim ersten echten 21.
- **Abnahme:** Erster echter Lauf ohne offene Abweichungen.

### Übergreifend: Tests, Abnahme, Abstimmung (20–30 h)

Vitest für `abo-core` und Planer (übernommene Tests + neue Fälle), Datenbanktests für RLS,
Integrationstests gegen gemockte Shopify-/PSP-APIs, manuelle Abnahme im Entwicklungsshop,
Abstimmungen mit Brandnooz, Shopify, Adyen, GoCardless.

### Summe

| Block                                | Stunden         |
| ------------------------------------ | --------------- |
| A0–A10                               | 153–210 h       |
| Tests, Abnahme, Abstimmung           | 20–30 h         |
| **Gesamt**                           | **≈ 175–240 h** |
| Bestellhistorie (Matrixify), separat | ca. 8 h         |

**Dauer:** ca. 7–9 Wochen bei einer Person in Vollzeit mit Claude Code, mit zwei Personen
ca. 5–6 Wochen (A5/A6/A8 laufen parallel zu A4/A7). Der Umzug (A9/A10) hängt zusätzlich an den
Vorlaufzeiten von Adyen, GoCardless, PayPal und Shopify – diese in Sprint A0 anstoßen.

**Vergleich zum Agenturangebot (198 h):** ähnlicher Aufwand, aber

- ohne Seal-Lizenz und Convex-Kosten, Daten in Deutschland, Code gehört uns;
- Adyen/GoCardless komplett in der App – die Altplattform kann abgeschaltet werden (im Angebot
  läuft sie für 2.652 Kunden weiter, der zweite Import ist dort nicht berechnet);
- keine Abhängigkeit von Seals Roadmap;
- die App ist nach Stufe 2 an weitere Händler verkaufbar.

---

## 10. Entscheidungen und offene Punkte

**Entschieden (Len, 01.12.2026; ENTSCHEIDUNGEN.md Punkt 102):**

1. **Framework:** Next.js 16 wie wawisys.
2. **Ort:** im wawisys-Monorepo (`apps/shopify-abo`, gemeinsames `packages/abo-core`).
3. **Hosting:** eigener Server bei Hetzner unter einer Subdomain, wie bei unseren anderen
   Shopify-Apps (Subdomain wird in Sprint A1 festgelegt).
4. **Zahlungskonten:** Adyen-Konto und GoCardless-Konto gehören Brandnooz.
5. **Wer bucht ab:** Variante 3 aus Abschnitt 2 – PayPal und neue Abos über Shopify, Adyen und
   GoCardless durch die App direkt bei Adyen bzw. GoCardless.

**Offen:**

6. **Welpenschutz – klärt Len mit Brandnooz.** Die Excel sagt: „Nach einer neuen Erstbestellung
   vergehen mindestens 7 Werktage bis zur nächsten Abbuchung. Fällt der 21. in dieses Fenster,
   wird diese Abbuchung verschoben, die folgenden sind wieder am 21.“ Offen ist, **wohin** sie
   verschoben wird. Beispiel: Erstbestellung am 17. März, 7 Werktage später ist der 26. März.
   Die Abbuchung am 21. bezahlt immer die Box des Folgemonats. Die Erstbestellung am 17. März
   bezahlt die erste Box; regulär wäre die nächste Abbuchung schon am 21. März (für die April-Box).
   - **Möglichkeit a – um die Werktage verschieben:** Abbuchung am 26. März für die April-Box,
     danach wieder am 21. April für die Mai-Box. Der Kunde bekommt jeden Monat eine Box.
   - **Möglichkeit b – auf den nächsten 21.:** Abbuchung erst am 21. April, und zwar für die
     Mai-Box. Die April-Box entfällt für diesen Kunden (zwischen erster und zweiter Box liegt ein
     Monat Pause).
   - Außerdem zu klären: **Welche Feiertage** zählen (bundesweit oder Bundesland des Lagers)?
     Gilt der Welpenschutz auch, wenn der Kunde bei der Erstbestellung die **nächste** Ausgabe
     wählt (dann ist die Box schon bezahlt und die erste Abbuchung liegt ohnehin einen Monat
     später)? Und gilt er für umgezogene Bestandskunden (Excel: „alle, neu und umgezogen“)?
   - Die App kann beide Varianten (Einstellung am Plan); der Aufwand ändert sich nicht.
7. **Mails:** eigener SMTP-Versand oder Klaviyo-Events (oder gemischt).
8. **Stufe 2 (App Store):** von Anfang an mitdenken (empfohlen, kostet kaum mehr) oder später.
9. **Kundenkonto-Modus** des Shops (klassisch oder neu) – bestimmt, ob das Portal zusätzlich als
   Customer-Account-Extension gebaut wird.
