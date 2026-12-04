# brandnooz Abo-App (Shopify)

Eigene Shopify-App für Abonnements von Brandnooz. Sie ersetzt Seal Subscriptions, die Convex-App und die Abrechnung der Altplattform.
Die Abo-Logik stammt aus wawisys (Phase S). Sie wurde einmalig in dieses Repo kopiert und wird hier als `abo-core` weitergepflegt.

- Konzept: [Abo-App-Shopify-Konzept.pdf](Abo-App-Shopify-Konzept.pdf)
- Sprintplan: [Abo-App-Shopify-Sprintplan.xlsx](Abo-App-Shopify-Sprintplan.xlsx)
- Server & nächste Schritte: [SERVER-UND-NAECHSTE-SCHRITTE.md](SERVER-UND-NAECHSTE-SCHRITTE.md)

Technik: Next.js 16, PostgreSQL 18, Job-Worker auf Postgres, Docker Compose auf einem Hetzner-Server, Deploy über GitHub Actions → ghcr.io.

Zugangsdaten stehen nie im Repo. Lokal liegen sie in `.env.server`, auf dem Server in `.env`, in GitHub als Secrets.
