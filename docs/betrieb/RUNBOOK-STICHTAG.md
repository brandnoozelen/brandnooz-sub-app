# Runbook: Trockenlauf und Stichtag einer Kohorte (A10)

Für den Umzug je Kohorte (Konzept §8). Ziel: Ab dem Stichtag bucht nur noch die App ab, vorher nur
die Altplattform (CLAUDE.md Regel 2). Nichts wird widerrufen (Regel 3). Rollen: **App** = wer die
Abo-App bedient, **Rails** = Team der Altplattform, **Brandnooz** = Freigabe.

## Vorher (bis 10 Tage vor dem Trockenlauf)

- [ ] Kohorte importiert (Seite „Umzug“), alle Abos „in Shopify angelegt“, Referenzen „ok“.
- [ ] Abgleich der Seite „Umzug“ (Datei ↔ App) ohne Fehler; Warnungen geklärt.
- [ ] `alertEmail` gesetzt (Kundenportal → Einstellungen), täglicher Abgleich ohne Fehler.
- [ ] Mail-Versand eingerichtet (sonst bekommen Kunden „Abo umgezogen“ nicht).
- [ ] `WORKER_CONCURRENCY=4` auf dem Server, Lasttest am Entwicklungsshop durch
      (`docs/betrieb/LASTTEST.md`).

## Trockenlauf am 21. vor dem Stichtag

Die Altplattform bucht wie immer ab. Die App rechnet nur.

1. **Rails:** nach dem Lauf die Abbuchungen dieses 21. der Kohorte als CSV liefern: Spalten
   `subscription_id`, `amount` (Euro oder Cent, inklusive Versand wie abgebucht).
2. **App:** Seite „Abgleich“ → Trockenlauf → Tag wählen, CSV hochladen, vergleichen.
3. Ergebnis ablegen (Screenshot oder Zahlen ins Ticket): Anzahl und Summe App/Altplattform, „nur
   in der App“, „nur in der Altplattform“, abweichende Beträge.
4. Jede Abweichung klären, bevor es weitergeht. Typische Ursachen: Pause oder Kündigung nach dem
   Export, Preisänderung, Prepaid-Restlieferungen, Versand im Preis (BSAS-25).
5. **Abnahme:** keine ungeklärte Abweichung. Sonst Trockenlauf am nächsten 21. wiederholen.

## Stichtag festlegen und aktivieren (nach dem Trockenlauf, vor dem nächsten 21.)

1. **Brandnooz:** Stichtag = der nächste 21. nach dem Trockenlauf. Kein Stichtag im November oder
   Dezember (Adventskalender).
2. **Rails:** bestätigt schriftlich, dass die Altplattform die Abos der Kohorte ab dem Stichtag nicht
   mehr abbucht und nichts kündigt oder widerruft (Mandate, Tokens, PayPal-Vereinbarungen bleiben).
3. **App:** Seite „Umzug“ → Lauf → Stichtag eintragen, Bestätigung anhaken, „Aktivieren“. Die App
   zieht Termine vor dem Stichtag nach, schickt „Abo umgezogen“ und setzt den nächsten Termin in
   Shopify.
4. **Rails:** Abrechnung der Kohorte zum Stichtag abschalten (nicht erst danach).

## Erster echter 21.

| Zeit           | Wer         | Was                                                                           |
| -------------- | ----------- | ----------------------------------------------------------------------------- |
| 14.            | App         | Planer legt Zyklen an, Erinnerungen und SEPA-Vorabankündigung gehen raus      |
| ca. 15.        | App         | GoCardless-Zahlungen mit Einzug am 21. angelegt (`sepaLeadDays`)              |
| 20., Abend     | Rails       | Kontrolle: Altplattform hat für die Kohorte nichts für den 21. geplant        |
| 21., ab 6 Uhr  | App         | Abbuchungen laufen; Seite „Abgleich“ von Hand starten, Jobs im Blick behalten |
| 21., Vormittag | App         | Stichprobe: 10 Bestellungen mit `payment-ok`, easyDHL druckt Labels           |
| 22., 6 Uhr     | automatisch | täglicher Abgleich, Mail an `alertEmail`                                      |
| 22.–28.        | App         | täglich: Abgleich, fehlgeschlagene Zahlungen, Wiederholungen (+3/+7 Tage)     |

**Abnahme A10:** Der erste echte Lauf endet ohne offene Abweichung im Abgleich. „Zahlung hängt“
bei GoCardless ist bis 8 Tage nach dem Termin normal.

## Wenn etwas schiefgeht

- **Doppelte Abbuchung** (Abgleich „Zwei bezahlte Abbuchungen“ oder Kunde meldet sich): in der App
  am Abo erstatten (Seite „Abos“ → Erstattung). Bei der Altplattform nachsehen, ob sie trotz
  Stichtag gebucht hat; dort erstatten.
- **Abbuchung vor dem Stichtag** (Regel 2): sofort melden, Ursache klären (Stichtag falsch
  eingetragen?), Kunden erstatten.
- **Viele Fehlschläge bei einem Anbieter:** Zugang prüfen (Zahlungsanbieter → Verbindung testen).
  Der Planer wiederholt nach Plan; nichts von Hand doppelt anstoßen.
- **Vor der Aktivierung** lässt sich ein Lauf auf „Umzug“ zurücknehmen. Danach nicht mehr: dann den
  Stichtag nicht verschieben, sondern Abos einzeln pausieren und mit Rails abstimmen.
- **Shopify nicht erreichbar:** Der Abgleich ist dann „unvollständig“ (Mail). Die Abbuchungs-Jobs
  wiederholen sich selbst.
