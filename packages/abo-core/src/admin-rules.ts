/*
 * Quelle: wawisys packages/db/src/queries/subscription-planning.ts (projectDeliveries) und
 * subscription-metrics.ts (MRR), Stand 03.12.2026.
 * Abo-App: ohne Datenbank; Betrag wie im Planer (cycleAmount, ohne Versand); Lieferungen vor dem
 * Stichtag der Kohorte rechnet noch die Altplattform ab (`byApp: false`, CLAUDE.md Regel 2).
 */
import {
  appBills,
  cycleAmount,
  isFinished,
  nextBillingAfter,
  nextDelivery,
  type AmountLine,
  type BillingState,
} from "./billing-rules.js";
import { deliveriesPerMonth } from "./subscription-metrics.js";
import type { RetentionDiscount } from "./subscription-rules.js";

export interface ProjectionContract extends BillingState {
  nextBillingAt: Date | null;
  billingFrom: string | null;
  retentionDiscount: RetentionDiscount | null;
}

export interface ProjectedBilling {
  /** Lieferung, die diese Abbuchung bezahlt */
  delivery: number;
  date: Date;
  /** Cent, ohne Versand */
  amount: number;
  /** false: Termin vor dem Stichtag – bucht noch die Altplattform ab */
  byApp: boolean;
}

/** Höchstens so viele Termine je Abo (Schutz bei kurzen Takten über lange Zeiträume) */
export const MAX_PROJECTED_PER_CONTRACT = 400;

/**
 * Abbuchungen eines laufenden Abos bis einschließlich `until`, im Takt vorausgerechnet. Ist für die
 * nächste Lieferung schon ein Zyklus offen (`openCycle`), steht sie in den Zyklen und fehlt hier.
 * Pausierte und beendete Abos haben keine absehbaren Termine.
 */
export function projectBillings(
  c: ProjectionContract,
  lines: AmountLine[],
  until: Date,
  openCycle: boolean,
): ProjectedBilling[] {
  if ((c.status !== "active" && c.status !== "cancelled") || !c.nextBillingAt) return [];
  let delivery = nextDelivery(c);
  let date = c.nextBillingAt;
  if (openCycle) {
    delivery++;
    date = nextBillingAfter(c.terms, date, date);
  }
  const result: ProjectedBilling[] = [];
  while (date.getTime() <= until.getTime() && result.length < MAX_PROJECTED_PER_CONTRACT) {
    if (isFinished(c, delivery)) break;
    result.push({
      delivery,
      date,
      amount: cycleAmount(lines, c.terms, delivery, date, c.retentionDiscount),
      byApp: appBills(c.billingFrom, date),
    });
    delivery++;
    date = nextBillingAfter(c.terms, date, date);
  }
  return result;
}

/**
 * Monatlicher wiederkehrender Umsatz eines Abos (Cent): nächste Abbuchung auf einen Monat
 * umgerechnet. Pausiert, beendet oder ohne weitere Abbuchung = 0.
 */
export function monthlyValue(c: ProjectionContract, lines: AmountLine[]): number {
  if ((c.status !== "active" && c.status !== "cancelled") || !c.nextBillingAt) return 0;
  const delivery = nextDelivery(c);
  if (isFinished(c, delivery)) return 0;
  const amount = cycleAmount(lines, c.terms, delivery, c.nextBillingAt, c.retentionDiscount);
  const perMonth = c.terms.fixed
    ? c.terms.fixed.days.length
    : deliveriesPerMonth(c.terms.intervalUnit, c.terms.intervalCount);
  return amount * perMonth;
}

/** Ist das ein Tag im Format „JJJJ-MM-TT“ (Datumsfelder im Admin)? */
export function isDayString(value: string): boolean {
  return /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(value);
}
