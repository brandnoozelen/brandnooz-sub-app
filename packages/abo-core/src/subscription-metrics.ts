/*
 * Quelle: wawisys packages/db/src/subscription-metrics.ts (Stand 03.12.2026), kopiert am 04.12.2026.
 * Änderungen gegenüber dem Original stehen als „Abo-App:“-Kommentar im Code.
 */
import { berlinDay, type IntervalUnit } from "./subscription-rules.js";

/*
 * Kennzahlen der Kundenabos (Sprint S9, Schritt 1). Reine Funktionen über Berliner Kalendermonate
 * („JJJJ-MM“), damit Monatsgrenzen und Zeitumstellung stimmen. Begriffe:
 * - Laufend: aktiv, pausiert mit Datum oder gekündigt, aber noch bis zum Ende beliefert.
 * - Abgang: ein Abo hört auf – gekündigt (Zeitpunkt der Kündigung), ausgelaufen (Laufzeit-Ende)
 *   oder nach gescheiterter Zahlung beendet.
 * - Abwanderung im Monat = Abgänge unter den am Monatsanfang laufenden Abos / deren Zahl.
 * - MRR = Wert der nächsten Lieferung jedes laufenden Abos, auf einen Monat umgerechnet.
 */

export interface MetricsContract {
  status: "active" | "paused" | "cancelled" | "ended" | "failed";
  startedAt: Date;
  cancelledAt: Date | null;
  /** Letzte Änderung – Zeitpunkt des Endes bei „ended“ und „failed“ ohne Kündigung */
  updatedAt: Date;
  cancelReason: string | null;
}

export const monthKey = (date: Date) => berlinDay(date).slice(0, 7);

/** „2026-11“ + n Monate */
export function addMonths(key: string, n: number): string {
  const [y, m] = key.split("-").map(Number) as [number, number];
  const total = y * 12 + (m - 1) + n;
  return `${Math.floor(total / 12)}-${String((total % 12) + 1).padStart(2, "0")}`;
}

/** Ab wann das Abo nicht mehr läuft (Monatsschlüssel); null = läuft noch */
export function stoppedMonth(c: MetricsContract): string | null {
  if (c.cancelledAt) return monthKey(c.cancelledAt);
  if (c.status === "ended" || c.status === "failed") return monthKey(c.updatedAt);
  return null;
}

/** Läuft das Abo am Anfang des Monats `key`? */
const runningAt = (c: MetricsContract, key: string) => {
  const stop = stoppedMonth(c);
  return monthKey(c.startedAt) < key && (stop === null || stop >= key);
};

/** Lieferungen je Monat bei diesem Takt (52 Wochen, 365 Tage im Jahr) */
export function deliveriesPerMonth(unit: IntervalUnit, count: number): number {
  const n = Math.max(1, count);
  switch (unit) {
    case "day":
      return 365 / 12 / n;
    case "week":
      return 52 / 12 / n;
    case "month":
      return 1 / n;
    case "year":
      return 1 / (12 * n);
  }
}

export interface MonthRow {
  month: string;
  /** Neu abgeschlossen */
  started: number;
  /** Abgänge (gekündigt, ausgelaufen, Zahlung gescheitert) */
  stopped: number;
  /** Laufend am Monatsanfang */
  runningAtStart: number;
  /** Abgänge / laufend am Anfang; null ohne laufende Abos */
  churnRate: number | null;
}

/** Die letzten `months` Monate bis einschließlich des aktuellen, älteste zuerst */
export function monthlySeries(contracts: MetricsContract[], months: number, now: Date): MonthRow[] {
  const current = monthKey(now);
  return Array.from({ length: months }, (_, i) => {
    const month = addMonths(current, i - months + 1);
    const atStart = contracts.filter((c) => runningAt(c, month));
    // Quote nur über die Abos vom Monatsanfang – im selben Monat begonnen und beendet zählt als
    // Abgang, verzerrt aber die Quote nicht
    const stoppedOfStart = atStart.filter((c) => stoppedMonth(c) === month).length;
    return {
      month,
      started: contracts.filter((c) => monthKey(c.startedAt) === month).length,
      stopped: contracts.filter((c) => stoppedMonth(c) === month).length,
      runningAtStart: atStart.length,
      churnRate: atStart.length > 0 ? stoppedOfStart / atStart.length : null,
    };
  });
}

export const COHORT_STEPS = [1, 2, 3, 6, 12] as const;

export interface CohortRow {
  month: string;
  size: number;
  /** Anteil noch laufender Abos nach 1, 2, 3, 6, 12 Monaten; null = noch nicht erreicht */
  retention: (number | null)[];
}

/** Bindung nach Startmonat für die letzten `months` Startmonate, neueste zuerst; leere ausgelassen */
export function cohorts(contracts: MetricsContract[], months: number, now: Date): CohortRow[] {
  const current = monthKey(now);
  const rows: CohortRow[] = [];
  for (let i = 0; i < months; i++) {
    const month = addMonths(current, -i);
    const members = contracts.filter((c) => monthKey(c.startedAt) === month);
    if (members.length === 0) continue;
    rows.push({
      month,
      size: members.length,
      retention: COHORT_STEPS.map((k) => {
        const at = addMonths(month, k);
        if (at > current) return null;
        const stillRunning = members.filter((c) => {
          const stop = stoppedMonth(c);
          return stop === null || stop >= at;
        }).length;
        return stillRunning / members.length;
      }),
    });
  }
  return rows;
}

/** Kündigungsgründe seit `since` (Monatsschlüssel), häufigste zuerst; ohne Angabe = „Ohne Angabe“ */
export function reasonCounts(
  contracts: MetricsContract[],
  since: string,
): { reason: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const c of contracts) {
    if (!c.cancelledAt || monthKey(c.cancelledAt) < since) continue;
    const reason = c.cancelReason?.trim() || "Ohne Angabe";
    counts.set(reason, (counts.get(reason) ?? 0) + 1);
  }
  return [...counts]
    .map(([reason, count]) => ({ reason, count }))
    .sort((a, b) => b.count - a.count || a.reason.localeCompare(b.reason, "de"));
}
