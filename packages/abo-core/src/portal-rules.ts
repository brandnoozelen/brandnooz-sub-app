/*
 * Kundenportal (Sprint A6): Was darf der Kunde gerade, und was passiert dann? Reine Regeln ohne
 * Datenbank. Quelle: wawisys packages/db/src/queries/subscription-portal.ts (Stand 03.12.2026),
 * pauseSubscription, cancelChoices, acceptRetentionOffer.
 * Abo-App: Pause = nächste Box um einen Takt verschieben (Brandnooz: einen Monat), höchstens
 * `pauseLimitPerYear` je Kalenderjahr (Reset 1.1.), gesperrt in der Mindestlaufzeit, während eines
 * Prepaid-Blocks und für Geschenk-Abos. „Längeres Intervall“ als Angebot gibt es (noch) nicht.
 */
import { nextBillingAfter, nextDelivery, type BillingState } from "./billing-rules.js";
import {
  atBerlinDay,
  berlinDay,
  cancellationEffectiveAfter,
  describeDays,
  formatDeliveryDate,
  snapToSchedule,
  type CancelReason,
  type CustomerAction,
  type GiftInfo,
  type RetentionDiscount,
  type RetentionOffer,
} from "./subscription-rules.js";

const DAY_MS = 24 * 60 * 60 * 1000;

export interface PortalContractState extends BillingState {
  nextBillingAt: Date | null;
  pauseYear: number | null;
  pausesInYear: number;
  giftInfo: GiftInfo | null;
  /** Prepaid „weiter monatlich“: Block vorbei, jetzt je Lieferung */
  prepaidSwitchedAt: Date | null;
}

export interface PortalSettings {
  customerActions: CustomerAction[];
  pauseLimitPerYear: number;
}

export type Check<T> = ({ ok: true } & T) | { ok: false; reason: string };

/** Pausen im laufenden Kalenderjahr (Berliner Zeit) */
export function pausesThisYear(
  c: Pick<PortalContractState, "pauseYear" | "pausesInYear">,
  now: Date,
): number {
  return c.pauseYear === Number(berlinDay(now).slice(0, 4)) ? c.pausesInYear : 0;
}

/** Läuft ein Prepaid-Block (bezahlte Lieferungen kommen noch bzw. Geschenk)? */
export function inPrepaidBlock(c: Pick<PortalContractState, "terms" | "prepaidSwitchedAt">) {
  return Boolean(c.terms.prepaid) && c.prepaidSwitchedAt === null;
}

/** Nächste Box um einen Takt verschieben: neuer Termin oder Grund, warum es nicht geht */
export function pauseCheck(
  c: PortalContractState,
  settings: PortalSettings,
  now: Date,
): Check<{ until: Date; left: number }> {
  if (!settings.customerActions.includes("pause"))
    return { ok: false, reason: "Pausieren ist bei diesem Abo nicht möglich." };
  if (c.status !== "active" || !c.nextBillingAt)
    return { ok: false, reason: "Nur ein laufendes Abo lässt sich pausieren." };
  if (c.giftInfo) return { ok: false, reason: "Geschenk-Abos lassen sich nicht pausieren." };
  if (inPrepaidBlock(c))
    return {
      ok: false,
      reason: "Deine bezahlten Lieferungen laufen noch – pausieren geht erst danach.",
    };
  const min = c.terms.minDeliveries ?? 0;
  if (c.deliveries < min)
    return {
      ok: false,
      reason: `In der Mindestlaufzeit (bis zur ${min}. Lieferung) ist Pausieren nicht möglich.`,
    };
  const used = pausesThisYear(c, now);
  if (used >= settings.pauseLimitPerYear)
    return {
      ok: false,
      reason:
        settings.pauseLimitPerYear === 0
          ? "Pausieren ist bei diesem Abo nicht möglich."
          : `Du hast dein Abo dieses Jahr schon ${used}× pausiert. Ab dem 1. Januar geht es wieder.`,
    };
  return {
    ok: true,
    until: nextBillingAfter(c.terms, c.nextBillingAt, c.nextBillingAt),
    left: settings.pauseLimitPerYear - used - 1,
  };
}

/**
 * Ordentliche Kündigung (§ 312k BGB: immer möglich): nach welcher Lieferung das Abo endet. Eine
 * Lieferung, die gerade abgebucht wird, kommt noch.
 */
export function cancelCheck(
  c: PortalContractState,
  chargingNow: boolean,
): Check<{ endsAfterDelivery: number; remaining: number }> {
  if (c.status === "cancelled") return { ok: false, reason: "Dein Abo ist schon gekündigt." };
  if (c.status === "ended" || c.status === "failed")
    return { ok: false, reason: "Dieses Abo ist beendet." };
  if (c.terms.prepaid?.after === "end")
    return {
      ok: false,
      reason: "Dieses Abo endet automatisch nach der letzten bezahlten Lieferung.",
    };
  const delivered = chargingNow ? nextDelivery(c) : c.deliveries;
  const endsAfterDelivery = cancellationEffectiveAfter(c.terms, delivered, c.prepaidThrough);
  return { ok: true, endsAfterDelivery, remaining: Math.max(0, endsAfterDelivery - c.deliveries) };
}

export interface OfferView {
  type: RetentionOffer["type"];
  title: string;
  text: string;
}

/**
 * Angebot zu einem Kündigungsgrund, wie der Kunde es sieht; null = direkt zur Kündigung. Höchstens
 * ein angenommenes Angebot je 365 Tage (`recentOffer`), sonst ließe es sich immer wieder abholen.
 */
export function presentOffer(
  reason: CancelReason,
  c: PortalContractState,
  recentOffer: boolean,
  now: Date,
): OfferView | null {
  const offer = reason.offer;
  if (!offer || recentOffer || c.giftInfo || inPrepaidBlock(c)) return null;
  const running = c.status === "active" && c.nextBillingAt !== null;
  switch (offer.type) {
    case "discount":
      if (c.status !== "active" && c.status !== "paused") return null;
      return {
        type: "discount",
        title: `${offer.percent} % Rabatt für dich`,
        text: `Bleib dabei und spare ${offer.percent} % auf ${
          offer.deliveries === 1
            ? "deine nächste Lieferung"
            : `deine nächsten ${offer.deliveries} Lieferungen`
        } – zusätzlich zu deinem Abo-Preis.`,
      };
    case "pause":
      if (!running) return null;
      return {
        type: "pause",
        title: `${describeDays(offer.days)} Pause statt Kündigung?`,
        text: `Bis zum ${formatDeliveryDate(offerPauseUntil(c, offer.days, now))} wird nichts geliefert und nichts berechnet. Danach geht es im gewohnten Takt weiter.`,
      };
    case "skip":
      if (!running) return null;
      return {
        type: "skip",
        title: "Nur die nächste Lieferung auslassen?",
        text: `Die Lieferung zum ${formatDeliveryDate(c.nextBillingAt!)} fällt aus und wird nicht berechnet. Danach geht es im gewohnten Takt weiter.`,
      };
    case "interval":
      // Abo-App: Intervallwechsel braucht einen anderen Selling Plan – folgt später
      return null;
  }
}

/** Pause aus einem Angebot: nächster Termin frühestens `days` Tage ab heute, im Takt */
export function offerPauseUntil(
  c: Pick<PortalContractState, "terms" | "nextBillingAt">,
  days: number,
  now: Date,
): Date {
  const earliest = new Date(
    Math.max(now.getTime() + days * DAY_MS, c.nextBillingAt?.getTime() ?? 0),
  );
  const snapped = snapToSchedule(c.terms, earliest);
  // Uhrzeit des bisherigen Termins behalten (Abbuchung früh am Morgen)
  const timed = c.nextBillingAt
    ? (atBerlinDay(berlinDay(snapped), c.nextBillingAt) ?? snapped)
    : snapped;
  return c.nextBillingAt && timed.getTime() <= c.nextBillingAt.getTime()
    ? nextBillingAfter(c.terms, c.nextBillingAt, c.nextBillingAt)
    : timed;
}

/** Rabatt aus einem Angebot: ab der nächsten noch nicht abgebuchten Lieferung */
export function offerDiscount(
  c: Pick<PortalContractState, "deliveries" | "prepaidThrough">,
  offer: Extract<RetentionOffer, { type: "discount" }>,
  chargingNow: boolean,
): RetentionDiscount {
  const fromDelivery = nextDelivery(c) + (chargingNow ? 1 : 0);
  return {
    percent: offer.percent,
    fromDelivery,
    toDelivery: fromDelivery + offer.deliveries - 1,
  };
}
