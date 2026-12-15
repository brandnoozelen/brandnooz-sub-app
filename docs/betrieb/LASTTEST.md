# Lasttest: 8.000 Abbuchungen an einem 21. (A10)

Stand 15.12.2026, Rechner B. Ziel laut Konzept: Ein 21. mit rund 8.000 Abbuchungen läuft durch,
ohne Rate-Limits zu reißen und ohne dass Webhooks oder Jobs liegen bleiben.

## 1. Datenbank und Planer (gemessen)

Test: `packages/db/src/lasttest.db.test.ts`, nur auf Zuruf (nicht in `pnpm test:db`):

```sh
LASTTEST=1 VITEST_DB=1 pnpm --filter @bnz-abo/db exec vitest run src/lasttest.db.test.ts
# andere Menge: LASTTEST_ABOS=16000
```

8.000 Abos (zwei Drittel Weg A, je ein Sechstel GoCardless und Adyen), alle am 21. fällig, lokale
Postgres 18 auf dem Mac (Rechner B):

| Schritt                                                   | vorher                    | nachher (A10)                     |
| --------------------------------------------------------- | ------------------------- | --------------------------------- |
| Planer am 14.: 8.000 Zyklen + Erinnerungen                | 27 s in einer Transaktion | 15 s in 8 Blöcken, längster 2,1 s |
| Planer 6 Tage vorher: GoCardless einreihen (SEPA-Vorlauf) | 1,2 s                     | 1,1 s                             |
| Planer am 21.: übrige Abbuchungen einreihen               | 6,0 s                     | 5,3 s                             |
| Planer 3 h später, alle Abbuchungen noch in der Schlange  | 5,7 s                     | 2,8 s (mit Statistik: 34 ms)      |
| Abgleich über alle Abos (ohne Netz)                       | –                         | 0,1 s                             |

Geändert nach der Messung:

- Der Planer legt in Schritt 1 höchstens 1.000 Abos je Lauf an (`PLANNER_BATCH`) und reiht sich
  bei mehr sofort neu ein. Vorher hielt er die Sperren auf 8.000 Abos 27 s lang; Webhooks und
  Kundenportal hätten so lange gewartet.
- Teilindex `jobs_open_by_contract` (Migration 0020): Die Frage „läuft für diesen Zyklus schon ein
  Job?“ blieb sonst bei vielen wartenden Abbuchungen quadratisch.
- Worker mit `WORKER_CONCURRENCY` parallelen Schleifen (Vorgabe 1, auf dem Server 4). Jobs werden
  über `SKIP LOCKED` verteilt; dieselbe Abbuchung sperrt `lockCharge`, der Idempotenz-Schlüssel
  verhindert doppelte Zahlungen.

## 2. Shopify und Anbieter (noch zu messen, Entwicklungsshop)

Rechnung: Je Abbuchung ein Job. Weg A ruft `subscriptionBillingAttemptCreate` auf, Weg B den
Anbieter und danach Bestellung, Zahlung und Tag in Shopify. Bei rund 0,5 s je Job schaffen
4 Schleifen etwa 8 Jobs/s, 8.000 Abbuchungen also in rund 20 Minuten. Der Admin-Client wiederholt
bei `THROTTLED` und 429 mit wachsendem Abstand. GoCardless wird schon 6 Tage vorher eingereiht und
verteilt sich.

Webhook-Spitze am 21.: je Weg-A-Abbuchung `subscription_billing_attempts/success` (bzw. failure),
dazu `orders/create` und `orders/paid` – zusammen etwa 3 je Abo, also bis zu 24.000 in der ersten
Stunde. Der Endpunkt prüft nur HMAC, schreibt den Eingang und antwortet 200 (Regel 4). Die Arbeit
liegt in Jobs.

Ablauf am Entwicklungsshop (BSAS-19), sobald die App dort läuft:

1. 500 Testverträge über den Umzug (Testdatei) mit Testkarte bzw. Bogus Gateway anlegen, Stichtag
   heute.
2. Planer laufen lassen. Messen: Dauer bis alle Abbuchungen ein Ergebnis haben, Zahl der
   `THROTTLED`-Wiederholungen im Log, `extensions.cost.throttleStatus` (Kontingent je Plan).
3. Auf 8.000 hochrechnen; bei Engpass `WORKER_CONCURRENCY` anpassen oder Weg A auf
   `subscriptionBillingCycleBulkCharge` umstellen (Konzept §6, bisher nicht nötig).
4. Webhook-Eingang: Antwortzeit unter Last (Ziel unter 1 s), keine 5xx, Jobs `shopify_webhook` ohne
   Rückstau nach 30 Minuten.
5. Danach Abgleich von Hand: keine Abweichung.
