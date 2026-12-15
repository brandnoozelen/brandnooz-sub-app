/*
 * Quelle: wawisys packages/db/src/queries/subscription-renewals.ts (Stand 03.12.2026), die reinen
 * Teile (Ende-Prüfung, Termin der nächsten Lieferung, Wiederholungstermin, Betrag).
 * Abo-App: ohne Datenbank, ohne Versand/Bestand (das macht Shopify); Lieferung nach Prepaid-Block
 * aus `prepaidThrough`; Stichtag der Kohorte (`billingFrom`, CLAUDE.md Regel 2).
 */
import {
  berlinDay,
  fixedDateAfter,
  nextDate,
  priceForDelivery,
  retentionPrice,
  type PlanTerms,
  type RetentionDiscount,
} from "./subscription-rules.js";

const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;

/** Erinnerung nur, wenn sie mindestens so lange vor dem Termin ankommt */
export const MIN_REMINDER_MS = DAY_MS;

export interface BillingState {
  status: "active" | "paused" | "cancelled" | "ended" | "failed";
  terms: PlanTerms;
  /** Bezahlte Lieferungen inkl. Erstbestellung */
  deliveries: number;
  /** Prepaid: Lieferungen bis einschließlich dieser sind bezahlt */
  prepaidThrough: number | null;
  endsAfterDelivery: number | null;
}

/**
 * Lieferung, die die nächste Abbuchung bezahlt (1 = Erstbestellung). Nach einem Prepaid-Block die
 * erste Lieferung danach, auch wenn `deliveries` nur die Erstbestellung zählt.
 */
export function nextDelivery(c: Pick<BillingState, "deliveries" | "prepaidThrough">): number {
  return Math.max(c.deliveries, c.prepaidThrough ?? 0) + 1;
}

/**
 * Ist das Abo vorbei, wenn als Nächstes `delivery` dran wäre? Gekündigt (Ende erreicht), Prepaid
 * ohne Fortsetzung nach dem Block, befristet (maxDeliveries).
 */
export function isFinished(c: BillingState, delivery = nextDelivery(c)): boolean {
  const done = delivery - 1;
  if (c.status === "cancelled" && c.endsAfterDelivery !== null && done >= c.endsAfterDelivery)
    return true;
  if (c.terms.prepaid?.after === "end" && c.prepaidThrough !== null && done >= c.prepaidThrough)
    return true;
  return c.terms.maxDeliveries !== null && done >= c.terms.maxDeliveries;
}

/**
 * Darf die App für einen Termin abbuchen? Nur mit Stichtag und nur für Termine ab dem Stichtag
 * (CLAUDE.md Regel 2: Vorher rechnet die Altplattform ab).
 */
export function appBills(billingFrom: string | null, dueAt: Date): boolean {
  return billingFrom !== null && berlinDay(dueAt) >= billingFrom;
}

/**
 * Nächster Abbuchungstermin nach dem bezahlten Termin `dueAt`: fest im Takt (Uhrzeit bleibt),
 * egal wie spät die Zahlung kam. Liegt er schon zurück (lange Wiederholungen), der nächste danach.
 */
export function nextBillingAfter(
  terms: Pick<PlanTerms, "intervalUnit" | "intervalCount" | "fixed">,
  dueAt: Date,
  now: Date,
): Date {
  const step = (from: Date) =>
    terms.fixed
      ? fixedDateAfter(from, terms.fixed.days)
      : nextDate(from, terms.intervalUnit, terms.intervalCount);
  let next = step(dueAt);
  for (let i = 0; i < 60 && next.getTime() <= now.getTime(); i++) next = step(next);
  return next;
}

/**
 * Zeitpunkt des nächsten Versuchs nach dem Fehlversuch Nr. `failed` (1 = erster) oder null, wenn
 * keine Versuche mehr übrig sind. Frühestens eine Stunde nach `now` (späte Ablehnung).
 */
export function retryAt(
  retryDays: number[],
  dueAt: Date,
  failed: number,
  now: Date,
): Date | null {
  const days = retryDays[failed - 1];
  if (days === undefined) return null;
  return new Date(Math.max(dueAt.getTime() + days * DAY_MS, now.getTime() + HOUR_MS));
}

export interface AmountLine {
  quantity: number;
  /** Stückpreis vor Abo-Rabatt, Cent */
  basePrice: number;
  pendingPrice: number | null;
  pendingFrom: Date | null;
}

/**
 * Betrag einer Abbuchung für Lieferung `delivery` am Termin `dueAt`, ohne Versand (rechnet
 * Shopify): je Position Grundpreis bzw. angekündigter Preis, Staffel, Rückhalterabatt. Nach dem
 * Prepaid-Block wird je Lieferung abgerechnet.
 */
export function cycleAmount(
  lines: AmountLine[],
  terms: PlanTerms,
  delivery: number,
  dueAt: Date,
  retention: RetentionDiscount | null = null,
): number {
  const perDelivery = { ...terms, prepaid: null };
  return lines.reduce((sum, l) => {
    const base =
      l.pendingPrice !== null && l.pendingFrom !== null && l.pendingFrom <= dueAt
        ? l.pendingPrice
        : l.basePrice;
    const unit = retentionPrice(
      priceForDelivery(base, perDelivery, delivery, lines.length),
      retention,
      delivery,
    );
    return sum + unit * l.quantity;
  }, 0);
}
