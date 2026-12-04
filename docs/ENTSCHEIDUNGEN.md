# Entscheidungen

Abweichungen vom Konzept (`docs/konzept/KONZEPT.md`) und neue Festlegungen. Neueste unten.

1. **Eigenes Repo statt wawisys-Monorepo** (04.12.2026, Len). Die Abo-Logik wird einmal kopiert (`packages/abo-core`), wawisys bleibt unverändert. Details: `SERVER-UND-NAECHSTE-SCHRITTE.md` Abschnitt 0.
2. **Altplattform = eigenes Rails-System von Brandnooz** (04.12.2026, Len). Den Export baut das Rails-Team (`docs/umzug/TICKET-Export-Altplattform.md`).
3. **Import aus wawisys erst in A9** (04.12.2026). `subscription-fields.ts` und `subscriptions.ts` aus wawisys sind für Seal, Recharge und Mollie gebaut. Unser Import liest das Rails-Format (`docs/umzug/`) und wird in A9 neu geschrieben; die Prüfung je Zeile wird übernommen.
