/*
 * Quelle: wawisys packages/db/src/box-rules.ts (Stand 03.12.2026), kopiert am 04.12.2026.
 * Änderungen gegenüber dem Original stehen als „Abo-App:“-Kommentar im Code.
 */
/*
 * Abo-Boxen (Sprint S7 Schritt 3), ohne Datenbank. Eine Box ist ein Artikel mit eigenem Preis,
 * dessen Inhalt andere Artikel sind:
 * - kuratiert: Der Händler plant den Inhalt je Monat voraus.
 * - selbst zusammenstellen: Der Kunde wählt genau `count` Artikel aus einer Kategorie.
 * Gebucht wird der Bestand der Inhalte, nicht der Box.
 */

export type BoxConfig = { kind: "curated" } | { kind: "pick"; categoryId: string; count: number };

/** Ein Inhalt der Box – Titel als Momentaufnahme für Packzettel und Rechnung */
export interface BoxItem {
  variantId: string;
  quantity: number;
  title: string;
}

export const MAX_BOX_COUNT = 24;

/** „2 × Espresso, 1 × Decaf“ */
export function boxLabel(items: BoxItem[]): string {
  return items.map((i) => `${i.quantity} × ${i.title}`).join(", ");
}

/** Gesamtzahl der Artikel in einer Auswahl */
export function boxCount(items: Pick<BoxItem, "quantity">[]): number {
  return items.reduce((sum, i) => sum + i.quantity, 0);
}

/** Fehler in der Auswahl einer Box zum Selbstzusammenstellen; null = in Ordnung */
export function pickIssue(
  config: Extract<BoxConfig, { kind: "pick" }>,
  picks: { variantId: string; quantity: number }[],
): string | null {
  if (picks.some((p) => !Number.isInteger(p.quantity) || p.quantity < 1))
    return "Bitte nur ganze Mengen wählen.";
  const total = boxCount(picks);
  if (total !== config.count)
    return `Bitte genau ${config.count} Artikel wählen (gewählt: ${total}).`;
  return null;
}

/** Fehler in der Box-Einstellung eines Artikels; null = in Ordnung */
export function boxConfigIssue(config: BoxConfig): string | null {
  if (config.kind === "pick") {
    if (!Number.isInteger(config.count) || config.count < 1 || config.count > MAX_BOX_COUNT)
      return `Anzahl 1 bis ${MAX_BOX_COUNT}.`;
  }
  return null;
}

/** Wie oft die Box mit diesem Bestand gepackt werden kann */
export function boxStock(
  items: Pick<BoxItem, "variantId" | "quantity">[],
  stock: Map<string, number>,
) {
  if (items.length === 0) return 0;
  return Math.min(
    ...items.map((i) => Math.floor(Math.max(0, stock.get(i.variantId) ?? 0) / i.quantity)),
  );
}

/** Liefermonat einer kuratierten Box (Berliner Kalender): „2026-11“ */
export function boxMonth(date: Date): string {
  return new Intl.DateTimeFormat("sv-SE", {
    timeZone: "Europe/Berlin",
    year: "numeric",
    month: "2-digit",
  })
    .format(date)
    .slice(0, 7);
}

/** „November 2026“ */
export function describeMonth(month: string): string {
  const [y, m] = month.split("-").map(Number);
  return new Intl.DateTimeFormat("de-DE", {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(Date.UTC(y!, m! - 1, 15)));
}
