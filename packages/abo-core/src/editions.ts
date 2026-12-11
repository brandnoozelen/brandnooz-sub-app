/*
 * Abo-App (neu, nicht aus wawisys): Ausgaben (Box eines Monats) mit Verkaufsfenster und der erste
 * Abbuchungstermin nach dem Abschluss (Konzept §5 „Startausgabe“, „Welpenschutz“).
 *
 * Brandnooz: Abbuchung am 21. eines Monats bezahlt die Box des Folgemonats. Die Erstbestellung
 * bezahlt die gewählte Ausgabe (bei Prepaid n Ausgaben ab der gewählten). Die nächste Abbuchung ist
 * deshalb der 21. im Monat der letzten bezahlten Ausgabe – wählt der Kunde die nächste Ausgabe,
 * liegt sie einen Monat später als bei der laufenden (keine Doppelzahlung).
 */
import { addDays, addWorkingDays, type HolidayRegion } from "./calendar.js";
import { describeMonth } from "./box-rules.js";
import { addMonths } from "./subscription-metrics.js";
import {
  atBerlinDay,
  berlinDay,
  deliveryDate,
  fixedDateAfter,
  fixedDeliveryDate,
  type PlanTerms,
} from "./subscription-rules.js";

/** Ausgabe = Box eines Monats, im Shop wählbar von `saleFrom` bis einschließlich `saleUntil` */
export interface Edition {
  /** Monat der Box „JJJJ-MM“ */
  month: string;
  title: string;
  saleFrom: string;
  saleUntil: string;
  /** Hinweis zur Lieferzeit für die Produktseite, z. B. „Versand ab 25. Februar“ */
  deliveryNote: string;
}

const MONTH = /^(\d{4})-(0[1-9]|1[0-2])$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

export function isMonth(value: string): boolean {
  return MONTH.test(value);
}

/** „Februar 2027“ */
export const editionTitle = describeMonth;

/** Vorgabe Brandnooz: im Verkauf vom 15. des Vormonats bis zum 15. des Folgemonats */
export function defaultEdition(month: string, saleDay = 15): Edition {
  const day = String(saleDay).padStart(2, "0");
  return {
    month,
    title: editionTitle(month),
    saleFrom: `${addMonths(month, -1)}-${day}`,
    saleUntil: `${addMonths(month, 1)}-${day}`,
    deliveryNote: "",
  };
}

/** Am Berliner Tag `day` wählbare Ausgaben, älteste zuerst */
export function editionsOnSale<T extends Pick<Edition, "month" | "saleFrom" | "saleUntil">>(
  editions: T[],
  day: string,
): T[] {
  return editions
    .filter((e) => e.saleFrom <= day && day <= e.saleUntil)
    .sort((a, b) => a.month.localeCompare(b.month));
}

export function editionIssues(e: Edition): { field: keyof Edition; message: string }[] {
  const issues: { field: keyof Edition; message: string }[] = [];
  if (!isMonth(e.month)) issues.push({ field: "month", message: "Monat als JJJJ-MM angeben." });
  if (e.title.trim().length < 2)
    issues.push({ field: "title", message: "Bitte einen Namen angeben." });
  if (!DAY.test(e.saleFrom)) issues.push({ field: "saleFrom", message: "Datum fehlt." });
  if (!DAY.test(e.saleUntil)) issues.push({ field: "saleUntil", message: "Datum fehlt." });
  else if (DAY.test(e.saleFrom) && e.saleFrom > e.saleUntil)
    issues.push({ field: "saleUntil", message: "Ende liegt vor dem Beginn." });
  if (e.deliveryNote.length > 200)
    issues.push({ field: "deliveryNote", message: "Höchstens 200 Zeichen." });
  return issues;
}

/** Welpenschutz: mindestens `days` Werktage zwischen Erstbestellung und nächster Abbuchung */
export interface PuppyProtection {
  days: number;
  /** shift = Abbuchung auf den ersten erlaubten Tag (a), next = auf den nächsten festen Termin (b) */
  mode: "shift" | "next";
  region: HolidayRegion;
}

export interface FirstRenewal {
  /** Erste Abbuchung nach der Erstbestellung */
  at: Date;
  /** Termin ohne Welpenschutz */
  regular: Date;
  /** Welpenschutz hat den Termin verschoben */
  protected: boolean;
}

/** Uhrzeit der Abbuchung an festen Terminen: 06:00 Berliner Zeit */
const MORNING = new Date("2026-01-01T05:00:00Z");
const morningOf = (day: string) => atBerlinDay(day, MORNING)!;

/**
 * Erste Abbuchung nach dem Abschluss am Zeitpunkt `orderedAt`.
 * - feste Termine + gewählte Ausgabe: Termin im Monat der letzten bezahlten Ausgabe
 * - feste Termine ohne Ausgabe: n-ter fester Termin nach der Bestellung (n = Prepaid-Lieferungen)
 * - Intervall: ein (Prepaid-)Intervall nach der Bestellung, Probezeit wie `initialSchedule`
 * Danach der Welpenschutz; liegt der Termin nicht nach dem Bestelltag, gilt er ebenfalls.
 */
export function firstRenewal(input: {
  orderedAt: Date;
  terms: Pick<PlanTerms, "intervalUnit" | "intervalCount" | "fixed" | "prepaid" | "trial">;
  edition: string | null;
  puppy: PuppyProtection;
}): FirstRenewal {
  const { orderedAt, terms, edition, puppy } = input;
  const blocks = terms.prepaid?.deliveries ?? 1;

  let regular: Date;
  if (terms.fixed && edition) {
    const day = String(terms.fixed.days[0]).padStart(2, "0");
    regular = morningOf(`${addMonths(edition, blocks - 1)}-${day}`);
  } else if (terms.fixed) {
    const first = fixedDateAfter(orderedAt, terms.fixed.days);
    regular = morningOf(berlinDay(fixedDeliveryDate(first, terms.fixed, blocks)));
  } else if (terms.trial) {
    regular = morningOf(addDays(berlinDay(orderedAt), terms.trial.days));
  } else {
    regular = deliveryDate(orderedAt, terms.intervalUnit, terms.intervalCount * blocks, 2);
  }

  const orderDay = berlinDay(orderedAt);
  const earliest = [
    addWorkingDays(orderDay, puppy.days, puppy.region),
    addDays(orderDay, 1),
  ].sort()[1]!;
  if (berlinDay(regular) >= earliest) return { at: regular, regular, protected: false };

  const shifted = atBerlinDay(earliest, regular)!;
  const at =
    puppy.mode === "next" && terms.fixed
      ? fixedDateAfter(shifted, terms.fixed.days, true)
      : shifted;
  return { at, regular, protected: true };
}
