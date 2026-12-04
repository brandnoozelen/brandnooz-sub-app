# brandnooz Abo-App (Shopify)

Eigene Shopify-App für Abonnements von Brandnooz. Sie ersetzt Seal Subscriptions, die Convex-App und die Abrechnung der Altplattform.
Die Abo-Logik stammt aus wawisys (Phase S). Sie wurde einmalig in dieses Repo kopiert und wird hier als `abo-core` weitergepflegt.

## Ordner

| Pfad                                                                         | Inhalt                                                                                                                                                                   |
| ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| [docs/konzept/](docs/konzept/)                                               | Konzept ([KONZEPT.md](docs/konzept/KONZEPT.md), PDF) und Sprintplan                                                                                                      |
| [docs/SERVER-UND-NAECHSTE-SCHRITTE.md](docs/SERVER-UND-NAECHSTE-SCHRITTE.md) | Server, Shopify-App, offene Punkte, Entscheidung eigenes Repo                                                                                                            |
| [docs/altplattform/](docs/altplattform/)                                     | DB-Struktur und Abo-Modell der Altplattform + [Abbildung in der App](docs/altplattform/ALTPLATTFORM-ABO-MODELL.md) (für den Umzug)                                       |
| [docs/umzug/](docs/umzug/)                                                   | Exportvorlage für den Betreiber der Altplattform (Excel + CSV) und Zuordnung Edition/Angebot → Shopify-Variante/Plan (`Zuordnung-Edition-Shopify.xlsx`, `zuordnung.sql`) |
| [docs/QUELLEN-WAWISYS.md](docs/QUELLEN-WAWISYS.md)                           | Welche wawisys-Dateien wohin übernommen werden                                                                                                                           |
| `referenz/`                                                                  | nur lokal, nicht im Repo: wawisys-Code als Kopiervorlage, Brandnooz-Breakdown                                                                                            |

Technik: Next.js 16, PostgreSQL 18, Job-Worker auf Postgres, Docker Compose auf einem Hetzner-Server, Deploy über GitHub Actions → ghcr.io.

Zugangsdaten stehen nie im Repo. Lokal liegen sie in `.env.server`, auf dem Server in `.env`, in GitHub als Secrets.
