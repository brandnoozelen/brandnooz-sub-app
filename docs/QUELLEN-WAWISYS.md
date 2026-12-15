# Quellen aus wawisys

Der wawisys-Code liegt **nur lokal** unter `referenz/` und ist nicht im Repo (`.gitignore`). Er dient als Kopiervorlage, geändert wird er hier nicht.

| Ordner                                                    | Inhalt                                                                                                                       |
| --------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `referenz/wawisys-komplett/`                              | ganzes wawisys-Monorepo (Stand 03.12.2026, ohne `.git` und `node_modules`)                                                   |
| `referenz/wawisys-abo-teil/`                              | 136 Dateien des Abo-Teils (Phase S). **Exakte Teilmenge** von `wawisys-komplett`: alle Dateien gleich, geprüft am 04.12.2026 |
| `referenz/Shopify brandnooz - project breakdown (3).xlsx` | Anforderungen von Brandnooz (Blatt „Project Breakdown_30.11.26“)                                                             |

Der Ordner `wawisys-abo-teil` reicht für die Abo-Logik. Infrastruktur wie Job-Worker, secret-box, Rate-Limit, Docker, Deploy und Lint-Konfiguration kommt aus `wawisys-komplett`.
Regel für jede kopierte Datei: Kopfkommentar mit `Quelle: wawisys <Pfad> (Stand 03.12.2026)`.

## Was wohin kommt (Konzept §4)

| wawisys (Pfad unter `packages/` bzw. `apps/`)                                     | Ziel in diesem Repo                                           | Art                                                                                                           |
| --------------------------------------------------------------------------------- | ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `db/src/subscription-rules.ts` + Test                                             | `abo-core`                                                    | 1:1                                                                                                           |
| `db/src/box-rules.ts` + Test                                                      | `abo-core`                                                    | 1:1                                                                                                           |
| `db/src/subscription-metrics.ts` + Test                                           | `abo-core` (Auswertung)                                       | 1:1                                                                                                           |
| `db/src/queries/subscription-planning.ts` (reine Rechenteile)                     | `abo-core`                                                    | herauslösen                                                                                                   |
| `import/src/subscription-fields.ts`, `subscriptions.ts` + Test                    | `abo-core` / Umzug                                            | 1:1, erweitert um Altplattform-Format                                                                         |
| `db/src/schema/subscription-contracts.ts`, `drizzle/0052…0081_subscription_*.sql` | eigenes Schema + neue Migrationen                             | angepasst: `shop_id` statt `tenant_id`, Shopify-GIDs, Zahlungsweg                                             |
| `db/src/schema/jobs.ts`, `roles.ts`, `columns.ts`                                 | Worker, DB-Rollen                                             | übernehmen                                                                                                    |
| `db/src/queries/subscription-renewals.ts` (A4)                                    | `db/src/queries/renewals.ts`, `abo-core/src/billing-rules.ts` | umgebaut: Bestellung entsteht in Shopify (Billing Attempt), Mail-Ausgang statt Mail-Jobs, Stichtag je Kohorte |
| `db/src/queries/subscription-portal.ts`, `storefront/src/app/site/[key]/abo/**`   | App-Proxy-Portal                                              | Logik übernommen, Schreiben über die Shopify-API                                                              |
| `db/src/queries/subscription-admin.ts`, `admin/src/app/(app)/abos/**`             | Admin-Seiten                                                  | Abfragen übernommen, Oberfläche neu in Polaris                                                                |
| `admin/src/app/(app)/einstellungen/abos/schema.ts` + Test                         | Plan-Editor                                                   | Zod-Schema 1:1                                                                                                |
| `admin/src/app/(app)/abos/umzug/**`, `db/src/queries/subscription-import.ts`      | Umzug (A9)                                                    | erweitert, siehe [altplattform/ALTPLATTFORM-ABO-MODELL.md](altplattform/ALTPLATTFORM-ABO-MODELL.md)           |
| `admin/src/lib/jobs/subscription-mail.ts`, Mail-Vorlagen                          | Mails (SMTP/Klaviyo)                                          | übernommen                                                                                                    |
| `admin/src/app/api/v1/subscriptions/**`                                           | nur bei Bedarf                                                | –                                                                                                             |
| `db/src/*.db.test.ts` (Abo)                                                       | Testvorlagen                                                  | anpassen an das Shop-Modell                                                                                   |
| `docs/ABOS.md`, `docs/SHOPIFY-ABO-APP.md`                                         | [konzept/KONZEPT.md](konzept/KONZEPT.md)                      | Konzept als Kopie                                                                                             |

**Nicht übernommen:** die übrigen Schemas (Katalog, Warenkorb, Bestellungen, Rechnungen, Versand, Bewertungen, Consent, Design usw.), `apps/web` sowie die Pakete `ui`, `legal`, `media`, `consent` und `apps`. Diese Aufgaben übernimmt Shopify.

## Hinweise

- Zugangsdaten: keine im wawisys-Ordner gefunden, nur `.env.example`. Treffer bei `shpat_` sind Prüfregeln und Doku-Text.
- `packages/db/drizzle` ist 16 MB groß, fast nur Snapshots. Für die App zählen nur die Abo-Migrationen als Vorlage.
- Regeln aus `referenz/wawisys-komplett/CLAUDE.md` und `docs/ENTWICKLERREGELN.md` gelten sinngemäß weiter, z. B. Zugriff nur über `withShop` analog `withTenant`.
