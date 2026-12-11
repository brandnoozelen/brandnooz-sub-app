# CLAUDE.md – brandnooz Abo-App (Shopify)

Eigene Shopify-App für die Box-Abos von Brandnooz. Sie ersetzt Seal, die Convex-App und die Abrechnung der Rails-Plattform („Altplattform“, brandnooz.de).
Stand, Entscheidungen, offene Punkte (gemeinsames Gedächtnis beider Rechner): `docs/CLAUDE-KONTEXT.md` · Arbeitsteilung Rechner A/B: `docs/team/ARBEITSTEILUNG.md` im Repo `brandnoozelen/devbrandnooz`
Konzept: `docs/konzept/KONZEPT.md` · Server/Schritte/offene Punkte: `docs/SERVER-UND-NAECHSTE-SCHRITTE.md` · Umzug: `docs/umzug/`, `docs/altplattform/` · Herkunft des Codes: `docs/QUELLEN-WAWISYS.md`

## Stack

pnpm + Turborepo · Next.js 16 App Router · TypeScript strict · PostgreSQL 18 + Drizzle · Zod · Vitest · Shopify App Bridge + Polaris-Webkomponenten · Job-Worker auf Postgres (`SKIP LOCKED`, kein Redis)

## Aufbau

- `packages/abo-core` (`@bnz-abo/core`): reine Abo-Logik ohne Datenbank, aus wawisys kopiert
- `packages/db` (`@bnz-abo/db`): Schema, Migrationen, `withShop`, secret-box, Job-Warteschlange
- `apps/shopify-abo`: die App (Next.js) mit Admin, Webhooks (`/api/webhooks`), Health (`/api/health`), Worker (`RUN_WORKER=1`); `shopify.app.toml`
- `referenz/` (nicht im Repo): wawisys-Code als Kopiervorlage, wird nie geändert

## Befehle

- Einmalig lokal: `scripts/db-local-setup.sh`, dann `pnpm --filter @bnz-abo/db db:migrate`
- `pnpm install` · `pnpm build` · `pnpm dev` (App auf Port 3200)
- Nach jeder Aufgabe: `pnpm check` (lint + typecheck + test), bei DB-Änderungen zusätzlich `pnpm test:db`

## Harte Regeln

1. **Trennung je Shop per RLS:** Fachliche Daten nur innerhalb von `withShop(db, shopId, …)` lesen und schreiben. Die App verbindet als `abo_app`, nie als Besitzer-Rolle. Jede neue Tabelle mit `shop_id` braucht eine RLS-Policy in einer Migration; ein Test prüft das.
2. **Genau eine abbuchende Stelle je Abo.** Nichts darf eine Abbuchung auslösen, solange die Altplattform dieses Abo noch abrechnet (Stichtag je Kohorte).
3. **Nie widerrufen:** Mandate, Tokens und PayPal-Vereinbarungen werden von der App nie gelöscht oder gekündigt, außer der Kunde wechselt die Zahlungsart.
4. **Webhooks:** HMAC prüfen, idempotent über `X-Shopify-Webhook-Id`, schnell mit 200 antworten, die Arbeit übernimmt ein Job.
5. **Validierung mit Zod** im Server; Fehlermeldungen auf Deutsch.
6. **Secrets** nur per Env, nie im Code. `.env.example` aktuell halten.
7. `drizzle-orm` nur über `@bnz-abo/db` importieren.
8. **Aus wawisys kopierter Code** bekommt einen Kopfkommentar `Quelle: wawisys <Pfad> (Stand …)`. Änderungen daran werden als `Abo-App:` kommentiert.
9. Entscheidungen, die vom Konzept abweichen, werden in `docs/ENTSCHEIDUNGEN.md` festgehalten.
