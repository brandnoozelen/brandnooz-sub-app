/*
 * Quelle: wawisys packages/db/src/subscription-rules.ts (Stand 03.12.2026), kopiert am 04.12.2026.
 * Änderungen gegenüber dem Original stehen als „Abo-App:“-Kommentar im Code.
 */
/*
 * Abo-Regeln ohne Datenbank (Sprint S1, docs/ABOS.md): Termine, Preis je Lieferung, Laufzeit.
 * Beträge in Cent. Auch im Browser nutzbar (Export "@wawisys/db/subscriptions").
 *
 * Begriffe: Ein Abo-Plan („selling plan“) ist das Angebot im Shop, ein Kundenabo der Vertrag
 * (`subscription_contracts`). Der Tarif des Händlers heißt `subscriptions` (Phase T).
 */

// Abo-App: formatPrice kommt aus money.ts statt aus catalog-rules.ts
import { formatPrice } from "./money.js";

export * from "./box-rules.js";

export const INTERVAL_UNITS = ["day", "week", "month", "year"] as const;
export type IntervalUnit = (typeof INTERVAL_UNITS)[number];

export type Discount =
  | { type: "none" }
  /** Prozent vom Artikelpreis, 1–100 */
  | { type: "percent"; value: number }
  /** Betrag in Cent je Stück */
  | { type: "amount"; value: number }
  /** Fester Stückpreis in Cent */
  | { type: "fixed"; value: number };

/** Ab der Lieferung `from` (1 = erste) gilt `discount` statt des Grundrabatts. */
export interface DiscountStep {
  from: number;
  discount: Discount;
}

export const PLAN_SHIPPING = ["normal", "first_only", "free"] as const;
export type PlanShipping = (typeof PLAN_SHIPPING)[number];

/** Was ein Kundenabo vom Plan beim Abschluss übernimmt (Momentaufnahme, `plan_terms`). */
export interface PlanTerms {
  name: string;
  intervalUnit: IntervalUnit;
  intervalCount: number;
  discount: Discount;
  discountSteps: DiscountStep[];
  /** Mindestlaufzeit in Lieferungen; null = jederzeit kündbar zur nächsten Lieferung */
  minDeliveries: number | null;
  /** Abo endet nach so vielen Lieferungen; null = unbefristet */
  maxDeliveries: number | null;
  /** Einmalig bei der ersten Bestellung, Cent */
  setupFee: number;
  /** Mindestwarenwert je Lieferung, Cent; null = keiner */
  minOrderValue: number | null;
  shipping: PlanShipping;
  /** Höherer Rabatt ab so vielen Positionen im selben Abo (S6); fehlt in älteren Abos */
  multiDiscount?: MultiDiscount | null;
  /** Gratis-Geschenk zu einer Lieferung (S6); fehlt in älteren Abos */
  gift?: PlanGift | null;
  /** Probezeit (S7): erste Lieferung vergünstigt, die zweite erst nach `days` Tagen */
  trial?: PlanTrial | null;
  /** Feste Termine (S7): jeden Monat an diesen Tagen statt im Intervall */
  fixed?: FixedSchedule | null;
  /** Prepaid (S7): so viele Lieferungen mit der ersten Zahlung, danach Ende oder normales Abo */
  prepaid?: PlanPrepaid | null;
  /** Mitgliedschaft (S8): Rabatt für Mitglieder im ganzen Shop; fehlt in älteren Abos */
  membership?: PlanMembership | null;
}

/**
 * Prepaid: `deliveries` Lieferungen einmal bezahlt. Danach endet das Abo oder läuft je Lieferung
 * bezahlt weiter (jederzeit kündbar) – eine stillschweigende Verlängerung um einen weiteren Block
 * wäre bei Verbrauchern unzulässig (§ 309 Nr. 9 BGB). Einen neuen Block kauft der Kunde im Portal.
 */
/** Geschenk-Abo (S7): an Bestellung und Abo; die Lieferadresse ist die des Beschenkten */
export interface GiftInfo {
  /** Geschenkmail an den Beschenkten (ohne Preise); null = keine */
  recipientEmail: string | null;
  /** Grußtext, höchstens 500 Zeichen; liegt der Sendung bei */
  message: string;
  /** Von wem – Name aus der Rechnungsadresse */
  from: string;
}

/**
 * Mitgliedschaft (S8): Solange das Abo läuft – nach einer Kündigung bis zum Ende der bezahlten
 * Zeit –, bekommt der Kunde `percent` Rabatt auf Einzelkäufe im Shop und sieht Artikel „nur für
 * Mitglieder“. Der Artikel zum Plan hat meist die Lieferart „ohne Versand“.
 */
export interface PlanMembership {
  percent: number;
}

/** Höchster Mitgliederrabatt in Prozent */
export const MAX_MEMBER_PERCENT = 50;

export interface PlanPrepaid {
  deliveries: number;
  after: "end" | "continue";
}

/** Probezeit: `percent` Rabatt auf die erste Lieferung (100 = gratis), Dauer in Tagen */
export interface PlanTrial {
  days: number;
  percent: number;
}

/**
 * Feste Termine, z. B. jeden 1. und 15. Bestellt wird bis `cutoffDays` Tage vor einem Termin,
 * sonst gilt der übernächste. Die erste Lieferung ist die Bestellung aus der Kasse.
 */
export interface FixedSchedule {
  /** Tage im Monat, 1–28, aufsteigend */
  days: number[];
  cutoffDays: number;
}

/** Ab `minLines` verschiedenen Artikeln im Abo gilt `discount`, wenn er günstiger ist */
export interface MultiDiscount {
  minLines: number;
  discount: Discount;
}

/** Artikel gratis zur Lieferung `delivery` (1 = erste Bestellung), solange Bestand da ist */
export interface PlanGift {
  variantId: string;
  quantity: number;
  delivery: number;
  /** Momentaufnahme beim Speichern des Plans, für Kasse und Admin */
  title: string;
}

/** Erstlaufzeit höchstens 24 Monate (§ 309 Nr. 9 a BGB). */
export const MAX_INITIAL_TERM_MONTHS = 24;
export const MAX_INTERVAL_COUNT: Record<IntervalUnit, number> = {
  day: 365,
  week: 52,
  month: 24,
  year: 2,
};

const TIME_ZONE = "Europe/Berlin";

interface WallTime {
  year: number;
  month: number; // 1–12
  day: number;
  hour: number;
  minute: number;
  second: number;
}

const partsFormat = new Intl.DateTimeFormat("en-US", {
  timeZone: TIME_ZONE,
  hourCycle: "h23",
  year: "numeric",
  month: "numeric",
  day: "numeric",
  hour: "numeric",
  minute: "numeric",
  second: "numeric",
});

function wallTime(date: Date): WallTime {
  const parts = Object.fromEntries(
    partsFormat.formatToParts(date).map((p) => [p.type, Number(p.value)]),
  );
  return {
    year: parts.year!,
    month: parts.month!,
    day: parts.day!,
    hour: parts.hour!,
    minute: parts.minute!,
    second: parts.second!,
  };
}

/** Berliner Ortszeit → Zeitpunkt. Bei der Zeitumstellung gilt der erste passende Zeitpunkt. */
function fromWallTime(w: WallTime, ms = 0): Date {
  const asUtc = Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute, w.second, ms);
  let guess = asUtc;
  for (let i = 0; i < 2; i++) {
    const seen = wallTime(new Date(guess));
    const seenUtc = Date.UTC(
      seen.year,
      seen.month - 1,
      seen.day,
      seen.hour,
      seen.minute,
      seen.second,
      ms,
    );
    guess += asUtc - seenUtc;
  }
  return new Date(guess);
}

function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/**
 * Nächster Termin nach `from`, in Berliner Ortszeit gerechnet (gleiche Uhrzeit, auch über die
 * Zeitumstellung). Monate und Jahre halten den Ankertag: Abschluss am 31. → 28./29.02. → 31.03.
 * `anchorDay` ist der Tag des ersten Termins (Standard: Tag von `from`).
 */
export function nextDate(from: Date, unit: IntervalUnit, count: number, anchorDay?: number): Date {
  const w = wallTime(from);
  if (unit === "day" || unit === "week") {
    const days = unit === "day" ? count : count * 7;
    const shifted = new Date(Date.UTC(w.year, w.month - 1, w.day + days));
    return fromWallTime(
      {
        ...w,
        year: shifted.getUTCFullYear(),
        month: shifted.getUTCMonth() + 1,
        day: shifted.getUTCDate(),
      },
      from.getMilliseconds(),
    );
  }
  const months = unit === "month" ? count : count * 12;
  const index = w.year * 12 + (w.month - 1) + months;
  const year = Math.floor(index / 12);
  const month = (index % 12) + 1;
  const day = Math.min(anchorDay ?? w.day, daysInMonth(year, month));
  return fromWallTime({ ...w, year, month, day }, from.getMilliseconds());
}

/** Termin der Lieferung `n` (1 = Abschluss), gerechnet vom Starttermin mit festem Ankertag. */
export function deliveryDate(start: Date, unit: IntervalUnit, count: number, n: number): Date {
  return nextDate(start, unit, count * (n - 1), wallTime(start).day);
}

/** Berliner Tag `days` Tage nach `from`, gleiche Uhrzeit */
function addDays(from: Date, days: number): Date {
  return nextDate(from, "day", days);
}

/** Nächster fester Termin nach `from` (bzw. ab `from`, wenn `inclusive`) */
export function fixedDateAfter(from: Date, days: number[], inclusive = false): Date {
  for (let d = inclusive ? 0 : 1; d <= 62; d++) {
    const date = addDays(from, d);
    if (days.includes(wallTime(date).day)) return date;
  }
  throw new Error("Keine festen Termine");
}

/** Erste Lieferung bei festen Terminen: frühestens `cutoffDays` Tage nach der Bestellung */
export function firstFixedDelivery(orderedAt: Date, fixed: FixedSchedule): Date {
  return fixedDateAfter(addDays(orderedAt, fixed.cutoffDays), fixed.days, true);
}

/** Lieferung `k` ab dem Anker (k = 1: der Anker selbst, danach die folgenden festen Termine) */
export function fixedDeliveryDate(anchor: Date, fixed: FixedSchedule, k: number): Date {
  let date = anchor;
  for (let i = 1; i < k; i++) date = fixedDateAfter(date, fixed.days);
  return date;
}

/** Termin auf den nächsten festen Termin schieben (Pause, Verschieben); ohne feste Termine gleich */
export function snapToSchedule(terms: Pick<PlanTerms, "fixed">, date: Date): Date {
  return terms.fixed ? fixedDateAfter(date, terms.fixed.days, true) : date;
}

/**
 * Plan beim Abschluss am Zeitpunkt `start`: Termin der ersten Lieferung, der zweiten und der
 * Takt-Anker (Probezeit: Lieferung 2 nach Ablauf; feste Termine: Lieferung 1 am Termin).
 */
export function initialSchedule(
  terms: Pick<PlanTerms, "intervalUnit" | "intervalCount" | "trial" | "fixed">,
  start: Date,
): { first: Date; second: Date; scheduleAnchor: Date | null; anchorCycle: number | null } {
  if (terms.fixed) {
    const first = firstFixedDelivery(start, terms.fixed);
    return {
      first,
      second: fixedDateAfter(first, terms.fixed.days),
      scheduleAnchor: first,
      anchorCycle: 1,
    };
  }
  if (terms.trial) {
    const second = addDays(start, terms.trial.days);
    return { first: start, second, scheduleAnchor: second, anchorCycle: 2 };
  }
  return {
    first: start,
    second: deliveryDate(start, terms.intervalUnit, terms.intervalCount, 2),
    scheduleAnchor: null,
    anchorCycle: null,
  };
}

/** „jeden 1. und 15. des Monats“ bzw. das Intervall */
export function describeSchedule(
  terms: Pick<PlanTerms, "intervalUnit" | "intervalCount" | "fixed">,
): string {
  if (!terms.fixed) return describeInterval(terms.intervalUnit, terms.intervalCount);
  const days = terms.fixed.days.map((d) => `${d}.`);
  const list = days.length === 1 ? days[0] : `${days.slice(0, -1).join(", ")} und ${days.at(-1)}`;
  return `jeden ${list} des Monats`;
}

/** Berliner Kalendertag „JJJJ-MM-TT“ eines Zeitpunkts (für Datumsfelder) */
export function berlinDay(date: Date): string {
  const w = wallTime(date);
  return `${w.year}-${String(w.month).padStart(2, "0")}-${String(w.day).padStart(2, "0")}`;
}

/** Zeitpunkt am Berliner Tag `day` („JJJJ-MM-TT“) zur Uhrzeit von `timeOf`; null bei Unsinn */
export function atBerlinDay(day: string, timeOf: Date): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!m) return null;
  const [year, month, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (month < 1 || month > 12 || d < 1 || d > daysInMonth(year, month)) return null;
  return fromWallTime({ ...wallTime(timeOf), year, month, day: d });
}

/** Rabatt, der für Lieferung `n` gilt (Staffel überschreibt den Grundrabatt). */
export function discountFor(
  terms: Pick<PlanTerms, "discount" | "discountSteps">,
  n: number,
): Discount {
  let current = terms.discount;
  let best = 0;
  for (const step of terms.discountSteps) {
    if (step.from <= n && step.from >= best) {
      current = step.discount;
      best = step.from;
    }
  }
  return current;
}

/** Stückpreis nach Rabatt, nie unter 0. Prozent kaufmännisch gerundet. */
export function applyDiscount(unitPrice: number, discount: Discount): number {
  switch (discount.type) {
    case "none":
      return unitPrice;
    case "percent":
      return Math.max(0, unitPrice - Math.round((unitPrice * discount.value) / 100));
    case "amount":
      return Math.max(0, unitPrice - discount.value);
    case "fixed":
      return discount.value;
  }
}

/** Stückpreis der Lieferung `n` für einen Artikel mit Preis `unitPrice`. */
export function priceForDelivery(
  unitPrice: number,
  terms: Pick<PlanTerms, "discount" | "discountSteps" | "multiDiscount" | "trial">,
  n: number,
  /** Positionen im selben Abo – für den Mehrartikel-Rabatt */
  lines = 1,
): number {
  let price = applyDiscount(unitPrice, discountFor(terms, n));
  const multi = terms.multiDiscount;
  // Es gilt der günstigere: Staffel, Mehrartikel-Rabatt oder Probezeit
  if (multi && lines >= multi.minLines)
    price = Math.min(price, applyDiscount(unitPrice, multi.discount));
  if (terms.trial && n === 1)
    price = Math.min(
      price,
      applyDiscount(unitPrice, { type: "percent", value: terms.trial.percent }),
    );
  return price;
}

/**
 * Preis eines Prepaid-Blocks ab Lieferung `from`: die Lieferungen einzeln gerechnet (Staffel,
 * Mehrartikel-Rabatt) und zusammengezählt. Ohne Prepaid der Preis der einen Lieferung.
 */
export function prepaidPrice(
  unitPrice: number,
  terms: Pick<PlanTerms, "discount" | "discountSteps" | "multiDiscount" | "trial" | "prepaid">,
  from: number,
  lines = 1,
  /** Rabatt je Lieferung zusätzlich anwenden (Rückhalteangebot) */
  adjust: (price: number, n: number) => number = (price) => price,
): number {
  const count = terms.prepaid?.deliveries ?? 1;
  let sum = 0;
  for (let n = from; n < from + count; n++)
    sum += adjust(priceForDelivery(unitPrice, terms, n, lines), n);
  return sum;
}

/** „Größe M · 6 Lieferungen im Voraus“ – Positionstext der Prepaid-Bestellung (S7) */
export function withPrepaidNote(label: string, deliveries: number): string {
  const note = `${deliveries} Lieferungen im Voraus`;
  return label ? `${label} · ${note}` : note;
}

/** Variantentext ohne den Prepaid-Vermerk – für die Positionen des Abos */
export function withoutPrepaidNote(label: string): string {
  return label.replace(/(^| · )\d+ Lieferungen im Voraus$/, "");
}

/**
 * Versand einer Verlängerung (Sprint S3): „Versand gratis“ und „nur erste Lieferung“ kosten
 * nichts, sonst gilt der Abo-Versand der Zone, ohne ihn der normale Versand mit seiner Grenze.
 */
export function renewalShipping(
  shipping: PlanShipping,
  zone: { price: number; freeFrom: number | null; subscriptionPrice?: number | null },
  goods: number,
): number {
  if (shipping !== "normal") return 0;
  if (zone.subscriptionPrice !== null && zone.subscriptionPrice !== undefined) {
    return zone.subscriptionPrice;
  }
  return zone.freeFrom !== null && goods >= zone.freeFrom ? 0 : zone.price;
}

/** Länge eines Intervalls in Monaten (für die Laufzeitgrenze); Tage und Wochen aufgerundet. */
function intervalMonths(unit: IntervalUnit, count: number): number {
  switch (unit) {
    case "day":
      return (count * 12) / 365;
    case "week":
      return (count * 7 * 12) / 365;
    case "month":
      return count;
    case "year":
      return count * 12;
  }
}

/** Mindestlaufzeit in Monaten (Lieferungen × Intervall); 0 ohne Mindestlaufzeit. */
export function minimumTermMonths(
  terms: Pick<PlanTerms, "intervalUnit" | "intervalCount" | "minDeliveries">,
): number {
  if (!terms.minDeliveries) return 0;
  return intervalMonths(terms.intervalUnit, terms.intervalCount) * terms.minDeliveries;
}

export interface PlanIssue {
  field: keyof PlanTerms | "discountSteps";
  message: string;
}

/** Fachliche Prüfung eines Plans; leere Liste = in Ordnung. Meldungen deutsch. */
export function planIssues(terms: PlanTerms): PlanIssue[] {
  const issues: PlanIssue[] = [];
  const max = MAX_INTERVAL_COUNT[terms.intervalUnit];
  if (
    !Number.isInteger(terms.intervalCount) ||
    terms.intervalCount < 1 ||
    terms.intervalCount > max
  )
    issues.push({ field: "intervalCount", message: `Intervall zwischen 1 und ${max} wählen.` });
  for (const d of [terms.discount, ...terms.discountSteps.map((s) => s.discount)]) {
    if (d.type === "percent" && (d.value < 1 || d.value > 100)) {
      issues.push({ field: "discount", message: "Rabatt zwischen 1 und 100 % angeben." });
      break;
    }
    if ((d.type === "amount" || d.type === "fixed") && d.value < 0) {
      issues.push({ field: "discount", message: "Beträge dürfen nicht negativ sein." });
      break;
    }
  }
  const froms = terms.discountSteps.map((s) => s.from);
  if (froms.some((f) => !Number.isInteger(f) || f < 2))
    issues.push({
      field: "discountSteps",
      message: "Eine Staffel beginnt frühestens mit der 2. Lieferung.",
    });
  else if (new Set(froms).size !== froms.length)
    issues.push({ field: "discountSteps", message: "Jede Lieferung nur einmal in der Staffel." });
  if (terms.minDeliveries !== null && terms.minDeliveries < 1)
    issues.push({
      field: "minDeliveries",
      message: "Mindestlaufzeit ab 1 Lieferung oder leer lassen.",
    });
  if (terms.maxDeliveries !== null && terms.maxDeliveries < 1)
    issues.push({ field: "maxDeliveries", message: "Ende ab 1 Lieferung oder leer lassen." });
  if (
    terms.minDeliveries !== null &&
    terms.maxDeliveries !== null &&
    terms.minDeliveries > terms.maxDeliveries
  )
    issues.push({
      field: "minDeliveries",
      message: "Die Mindestlaufzeit ist länger als das Abo.",
    });
  if (minimumTermMonths(terms) > MAX_INITIAL_TERM_MONTHS)
    issues.push({
      field: "minDeliveries",
      message: "Die Mindestlaufzeit darf höchstens 24 Monate betragen (§ 309 Nr. 9 BGB).",
    });
  if (terms.setupFee < 0)
    issues.push({ field: "setupFee", message: "Gebühr darf nicht negativ sein." });
  if (terms.minOrderValue !== null && terms.minOrderValue < 0)
    issues.push({ field: "minOrderValue", message: "Mindestwert darf nicht negativ sein." });
  const multi = terms.multiDiscount;
  if (multi) {
    if (!Number.isInteger(multi.minLines) || multi.minLines < 2 || multi.minLines > 20)
      issues.push({ field: "multiDiscount", message: "Ab 2 bis 20 Artikeln." });
    else if (multi.discount.type === "none")
      issues.push({ field: "multiDiscount", message: "Bitte einen Rabatt angeben." });
    else if (
      multi.discount.type === "percent" &&
      (multi.discount.value < 1 || multi.discount.value > 100)
    )
      issues.push({ field: "multiDiscount", message: "Rabatt zwischen 1 und 100 % angeben." });
  }
  const trial = terms.trial;
  if (trial) {
    if (!Number.isInteger(trial.days) || trial.days < 1 || trial.days > 90)
      issues.push({ field: "trial", message: "Probezeit 1 bis 90 Tage." });
    if (!Number.isInteger(trial.percent) || trial.percent < 1 || trial.percent > 100)
      issues.push({ field: "trial", message: "Rabatt in der Probezeit 1 bis 100 %." });
    if (terms.minDeliveries !== null && terms.minDeliveries > 1)
      issues.push({
        field: "trial",
        message:
          "Probezeit und Mindestlaufzeit schließen sich aus – in der Probezeit muss Kündigen gehen.",
      });
  }
  const fixed = terms.fixed;
  if (fixed) {
    const days = fixed.days;
    if (
      days.length < 1 ||
      days.length > 4 ||
      days.some((d) => !Number.isInteger(d) || d < 1 || d > 28) ||
      days.some((d, i) => i > 0 && d <= days[i - 1]!)
    )
      issues.push({ field: "fixed", message: "1 bis 4 Tage zwischen 1 und 28, z. B. „1, 15“." });
    if (!Number.isInteger(fixed.cutoffDays) || fixed.cutoffDays < 0 || fixed.cutoffDays > 14)
      issues.push({ field: "fixed", message: "Bestellschluss 0 bis 14 Tage vorher." });
    if (trial)
      issues.push({ field: "fixed", message: "Feste Termine und Probezeit gehen nicht zusammen." });
  }
  const prepaid = terms.prepaid;
  if (prepaid) {
    if (!Number.isInteger(prepaid.deliveries) || prepaid.deliveries < 2 || prepaid.deliveries > 24)
      issues.push({ field: "prepaid", message: "Prepaid mit 2 bis 24 Lieferungen." });
    else if (
      intervalMonths(terms.intervalUnit, terms.intervalCount) * prepaid.deliveries >
      MAX_INITIAL_TERM_MONTHS
    )
      issues.push({
        field: "prepaid",
        message: "Ein Prepaid-Block darf höchstens 24 Monate dauern (§ 309 Nr. 9 BGB).",
      });
    if (prepaid.after !== "end" && prepaid.after !== "continue")
      issues.push({ field: "prepaid", message: "Bitte wählen, wie es danach weitergeht." });
    if (trial)
      issues.push({ field: "prepaid", message: "Prepaid und Probezeit gehen nicht zusammen." });
    if (terms.minDeliveries !== null || terms.maxDeliveries !== null)
      issues.push({
        field: "prepaid",
        message:
          "Bei Prepaid ergibt sich die Laufzeit aus dem Block – Mindestlaufzeit und Ende leer lassen.",
      });
  }
  const membership = terms.membership;
  if (membership) {
    if (
      !Number.isInteger(membership.percent) ||
      membership.percent < 1 ||
      membership.percent > MAX_MEMBER_PERCENT
    )
      issues.push({
        field: "membership",
        message: `Mitgliederrabatt 1 bis ${MAX_MEMBER_PERCENT} %.`,
      });
    if (terms.gift)
      issues.push({
        field: "membership",
        message: "Eine Mitgliedschaft hat kein Gratis-Geschenk – es gibt keine Lieferung dazu.",
      });
  }
  const gift = terms.gift;
  if (gift) {
    if (!Number.isInteger(gift.delivery) || gift.delivery < 1 || gift.delivery > 52)
      issues.push({ field: "gift", message: "Geschenk zur 1. bis 52. Lieferung." });
    else if (terms.maxDeliveries !== null && gift.delivery > terms.maxDeliveries)
      issues.push({ field: "gift", message: "So viele Lieferungen hat das Abo nicht." });
    if (!Number.isInteger(gift.quantity) || gift.quantity < 1 || gift.quantity > 10)
      issues.push({ field: "gift", message: "Menge 1 bis 10." });
  }
  return issues;
}

/**
 * Nach wie vielen Lieferungen eine Kündigung wirkt, die nach `delivered` Lieferungen eingeht:
 * zur nächsten Lieferung, aber nicht vor dem Ende der Mindestlaufzeit.
 */
export function cancellationEffectiveAfter(
  terms: Pick<PlanTerms, "minDeliveries">,
  delivered: number,
  /** Prepaid (S7): bezahlte Lieferungen kommen noch */
  prepaidThrough: number | null = null,
): number {
  return Math.max(delivered, terms.minDeliveries ?? 0, prepaidThrough ?? 0);
}

/** „jede Woche“, „alle 4 Wochen“, „jeden Monat“, „alle 2 Monate“, „jedes Jahr“ */
export function describeInterval(unit: IntervalUnit, count: number): string {
  const one = { day: "jeden Tag", week: "jede Woche", month: "jeden Monat", year: "jedes Jahr" };
  const many = { day: "Tage", week: "Wochen", month: "Monate", year: "Jahre" };
  return count === 1 ? one[unit] : `alle ${count} ${many[unit]}`;
}

/** „10 %“, „2,00 € günstiger“, „Festpreis 9,90 €“, „kein Rabatt“ */
export function describeDiscount(discount: Discount): string {
  switch (discount.type) {
    case "none":
      return "kein Rabatt";
    case "percent":
      return `${discount.value} %`;
    case "amount":
      return `${formatPrice(discount.value)} günstiger`;
    case "fixed":
      return `Festpreis ${formatPrice(discount.value)}`;
  }
}

/** Kundenaktionen im Portal (S4), vom Händler erlaubt. Kündigen ist immer möglich (§ 312k BGB). */
export const CUSTOMER_ACTIONS = {
  pause: "Pausieren",
  skip: "Lieferung überspringen",
  reschedule: "Termin verschieben",
  changeInterval: "Intervall ändern",
  changeQuantity: "Menge ändern",
  swap: "Artikel tauschen",
  addOneTime: "Einmal-Artikel hinzufügen",
  changeAddress: "Lieferadresse ändern",
} as const;
export type CustomerAction = keyof typeof CUSTOMER_ACTIONS;
export const CUSTOMER_ACTION_KEYS = Object.keys(CUSTOMER_ACTIONS) as CustomerAction[];

const dateFormat = new Intl.DateTimeFormat("de-DE", {
  timeZone: TIME_ZONE,
  day: "numeric",
  month: "long",
  year: "numeric",
});

/** 29. Oktober 2026 (Berliner Datum) */
export function formatDeliveryDate(date: Date): string {
  return dateFormat.format(date);
}

/**
 * Die Bedingungen eines Abos in Sätzen – direkt über „Zahlungspflichtig abonnieren“ (§ 312j BGB)
 * und in der Bestätigungsmail. Preise je Lieferung mit Staffel (PAngV), ohne Versand.
 */
export function subscriptionFacts(
  terms: PlanTerms,
  lines: { listPrice: number; quantity: number }[],
  start: Date,
): string[] {
  const amount = (n: number) =>
    lines.reduce(
      (sum, l) => sum + priceForDelivery(l.listPrice, terms, n, lines.length) * l.quantity,
      0,
    );
  const until = terms.maxDeliveries ?? Number.POSITIVE_INFINITY;
  // Preiswechsel: 2. Lieferung und jede Staffel; gleiche Beträge nacheinander zusammengefasst
  const points = [...new Set([1, 2, ...terms.discountSteps.map((s) => s.from)])]
    .filter((n) => n <= until)
    .sort((a, b) => a - b);
  const prices: { from: number; amount: number }[] = [];
  for (const from of points) {
    const value = amount(from);
    if (prices.at(-1)?.amount !== value) prices.push({ from, amount: value });
  }
  const priceText =
    prices.length === 1
      ? `Preis je Lieferung: ${formatPrice(prices[0]!.amount)}`
      : `Preis je Lieferung: ${prices
          .map((p, i) =>
            i === 0
              ? `${formatPrice(p.amount)} für die 1. Lieferung`
              : `ab der ${p.from}. Lieferung ${formatPrice(p.amount)}`,
          )
          .join(", ")}`;
  const interval = describeSchedule(terms);
  const schedule = initialSchedule(terms, start);
  if (terms.prepaid) return prepaidFacts(terms, terms.prepaid, lines, amount, schedule);
  const facts = [
    terms.maxDeliveries === 1
      ? "Eine Lieferung"
      : terms.fixed
        ? `Lieferung ${interval}, die erste zum ${formatDeliveryDate(schedule.first)} (Bestellschluss ${terms.fixed.cutoffDays === 0 ? "am Termin" : `${terms.fixed.cutoffDays} Tage vorher`}), die zweite zum ${formatDeliveryDate(schedule.second)}`
        : `Lieferung ${interval}, die zweite voraussichtlich am ${formatDeliveryDate(schedule.second)}`,
    priceText,
  ];
  if (terms.trial)
    facts.push(
      `Probezeit ${terms.trial.days} Tage: die erste Lieferung ${terms.trial.percent === 100 ? "gratis" : `mit ${terms.trial.percent} % Rabatt`}, danach der Preis oben. Vor dem Wechsel erinnern wir dich; bis dahin jederzeit kündbar`,
    );
  if (terms.multiDiscount && lines.length < terms.multiDiscount.minLines)
    facts.push(
      `Ab ${terms.multiDiscount.minLines} Artikeln im Abo: ${describeDiscount(terms.multiDiscount.discount)} Rabatt`,
    );
  if (terms.gift)
    facts.push(
      `Gratis zur ${terms.gift.delivery}. Lieferung: ${terms.gift.quantity > 1 ? `${terms.gift.quantity} × ` : ""}${terms.gift.title} (solange vorrätig)`,
    );
  if (terms.setupFee > 0)
    facts.push(`Einmalige Einrichtungsgebühr: ${formatPrice(terms.setupFee)}`);
  facts.push(
    {
      normal: "Versand je Lieferung laut Versandkosten",
      first_only: "Versandkosten nur für die erste Lieferung",
      free: "Versand kostenlos",
    }[terms.shipping],
  );
  if (terms.maxDeliveries !== 1)
    facts.push(
      terms.maxDeliveries
        ? `Endet automatisch nach ${terms.maxDeliveries} Lieferungen`
        : "Läuft unbefristet",
    );
  if (terms.maxDeliveries !== 1)
    facts.push(
      terms.minDeliveries
        ? `Mindestlaufzeit ${terms.minDeliveries} Lieferungen, danach jederzeit zur nächsten Lieferung kündbar`
        : "Jederzeit zur nächsten Lieferung kündbar",
    );
  return facts;
}

/** Bedingungen eines Prepaid-Plans (S7): Blockpreis, Termine, was danach passiert */
function prepaidFacts(
  terms: PlanTerms,
  prepaid: PlanPrepaid,
  lines: { listPrice: number; quantity: number }[],
  amount: (n: number) => number,
  schedule: ReturnType<typeof initialSchedule>,
): string[] {
  const n = prepaid.deliveries;
  const each = Array.from({ length: n }, (_, i) => amount(i + 1));
  const block = each.reduce((sum, a) => sum + a, 0);
  const facts = [
    `${n} Lieferungen ${describeSchedule(terms)}, einmal bezahlt: ${formatPrice(block)}${
      each.every((a) => a === each[0]) ? ` (${formatPrice(each[0]!)} je Lieferung)` : ""
    }`,
    terms.fixed
      ? `Die erste Lieferung zum ${formatDeliveryDate(schedule.first)}, die zweite zum ${formatDeliveryDate(schedule.second)}`
      : `Die zweite Lieferung voraussichtlich am ${formatDeliveryDate(schedule.second)}`,
    {
      normal: `Versandkosten für alle ${n} Lieferungen werden jetzt mitberechnet`,
      first_only: "Versandkosten nur für die erste Lieferung",
      free: "Versand kostenlos",
    }[terms.shipping],
  ];
  if (terms.multiDiscount && lines.length < terms.multiDiscount.minLines)
    facts.push(
      `Ab ${terms.multiDiscount.minLines} Artikeln im Abo: ${describeDiscount(terms.multiDiscount.discount)} Rabatt`,
    );
  if (terms.gift && terms.gift.delivery <= n)
    facts.push(
      `Gratis zur ${terms.gift.delivery}. Lieferung: ${terms.gift.quantity > 1 ? `${terms.gift.quantity} × ` : ""}${terms.gift.title} (solange vorrätig)`,
    );
  if (terms.setupFee > 0)
    facts.push(`Einmalige Einrichtungsgebühr: ${formatPrice(terms.setupFee)}`);
  facts.push(
    prepaid.after === "end"
      ? `Endet automatisch nach der ${n}. Lieferung, ohne Kündigung. Verlängern kannst du vorher im Kundenportal`
      : `Danach läuft das Abo weiter, je Lieferung bezahlt (${formatPrice(amount(n + 1))} ohne Versand) und jederzeit zur nächsten Lieferung kündbar. Vorher erinnern wir dich`,
  );
  return facts;
}

/* ---- Kündigung mit Grund und Rückhalteangebot (S6) ---- */

/**
 * Angebot, das das Kundenportal zu einem Kündigungsgrund zeigt. Immer überspringbar; der
 * Kündigungsbutton (§ 312k BGB) zeigt keine Angebote.
 */
export type RetentionOffer =
  /** Ein Plan mit längerem Intervall, der für alle Artikel des Abos gilt */
  | { type: "interval" }
  /** Zusätzlich zum Abo-Rabatt, Prozent 1–50, für 1–12 Lieferungen */
  | { type: "discount"; percent: number; deliveries: number }
  /** Pausieren für 7–365 Tage */
  | { type: "pause"; days: number }
  | { type: "skip" };
export type RetentionOfferType = RetentionOffer["type"];

export const RETENTION_OFFER_TYPES = {
  interval: "Längeres Intervall",
  discount: "Rabatt für die nächsten Lieferungen",
  pause: "Pausieren",
  skip: "Nächste Lieferung überspringen",
} as const;

export interface CancelReason {
  /** Bleibt beim Umbenennen gleich – für die Auswertung (S9) */
  id: string;
  label: string;
  offer: RetentionOffer | null;
}

export const MAX_CANCEL_REASONS = 8;
/** „Anderer Grund“ mit Freitext steht immer am Ende, ohne Angebot */
export const OTHER_REASON: CancelReason = { id: "other", label: "Anderer Grund", offer: null };

export const DEFAULT_CANCEL_REASONS: CancelReason[] = [
  {
    id: "too_much",
    label: "Zu viel Ware – ich komme nicht hinterher",
    offer: { type: "interval" },
  },
  {
    id: "too_expensive",
    label: "Zu teuer",
    offer: { type: "discount", percent: 15, deliveries: 3 },
  },
  { id: "not_needed", label: "Brauche gerade nichts", offer: { type: "pause", days: 60 } },
  { id: "unhappy", label: "Bin nicht zufrieden", offer: null },
];

/** 60 → „2 Monate“, 14 → „2 Wochen“, 10 → „10 Tage“ */
export function describeDays(days: number): string {
  if (days % 30 === 0) return days === 30 ? "1 Monat" : `${days / 30} Monate`;
  if (days % 7 === 0) return days === 7 ? "1 Woche" : `${days / 7} Wochen`;
  return days === 1 ? "1 Tag" : `${days} Tage`;
}

/** Für Admin und Verlauf: „15 % auf die nächsten 3 Lieferungen“ */
export function describeOffer(offer: RetentionOffer): string {
  switch (offer.type) {
    case "interval":
      return "Längeres Intervall";
    case "discount":
      return `${offer.percent} % auf die nächste${offer.deliveries === 1 ? " Lieferung" : `n ${offer.deliveries} Lieferungen`}`;
    case "pause":
      return `${describeDays(offer.days)} pausieren`;
    case "skip":
      return "Nächste Lieferung überspringen";
  }
}

/** Eingabe prüfen (Admin, API); Meldung oder null */
export function offerIssue(offer: RetentionOffer): string | null {
  if (offer.type === "discount") {
    if (!Number.isInteger(offer.percent) || offer.percent < 1 || offer.percent > 50)
      return "Rabatt als ganze Zahl von 1 bis 50 %.";
    if (!Number.isInteger(offer.deliveries) || offer.deliveries < 1 || offer.deliveries > 12)
      return "Rabatt für 1 bis 12 Lieferungen.";
  }
  if (
    offer.type === "pause" &&
    (!Number.isInteger(offer.days) || offer.days < 7 || offer.days > 365)
  )
    return "Pausieren für 7 bis 365 Tage.";
  return null;
}

/** Angenommener Rabatt am Abo: gilt für die Lieferungen `fromDelivery` bis `toDelivery` */
export interface RetentionDiscount {
  percent: number;
  fromDelivery: number;
  toDelivery: number;
}

/** Stückpreis nach Abo-Rabatt, dazu der Rückhalterabatt, wenn er für Lieferung `n` gilt */
export function retentionPrice(
  unitPrice: number,
  discount: RetentionDiscount | null,
  n: number,
): number {
  if (!discount || n < discount.fromDelivery || n > discount.toDelivery) return unitPrice;
  return applyDiscount(unitPrice, { type: "percent", value: discount.percent });
}

/** Rabattcode, der auch für Folgelieferungen gilt (P2 Schritt 2); `toDelivery` null = immer */
export interface CouponDiscount {
  code: string;
  percent: number;
  toDelivery: number | null;
}

/** Stückpreis mit dem Rabattcode des Abos, wenn er für Lieferung `n` noch gilt */
export function couponPrice(unitPrice: number, coupon: CouponDiscount | null, n: number): number {
  if (!coupon || (coupon.toDelivery !== null && n > coupon.toDelivery)) return unitPrice;
  return applyDiscount(unitPrice, { type: "percent", value: coupon.percent });
}

/** „10 % Rabattcode WILLKOMMEN10 bis Lieferung 3“ bzw. „… auf jede Lieferung“ */
export function describeCoupon(coupon: CouponDiscount): string {
  return `${coupon.percent} % Rabattcode ${coupon.code} ${
    coupon.toDelivery === null ? "auf jede Lieferung" : `bis Lieferung ${coupon.toDelivery}`
  }`;
}

/** Ungefähre Länge eines Intervalls in Tagen – zum Vergleichen („länger als bisher“) */
export function intervalDays(unit: IntervalUnit, count: number): number {
  return count * { day: 1, week: 7, month: 30, year: 365 }[unit];
}
