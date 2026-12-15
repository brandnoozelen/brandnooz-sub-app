import { describe, expect, it } from "vitest";
import {
  appBills,
  cycleAmount,
  isFinished,
  nextBillingAfter,
  nextDelivery,
  retryAt,
  type BillingState,
} from "./billing-rules.js";
import type { PlanTerms } from "./subscription-rules.js";

const terms: PlanTerms = {
  name: "Monatlich",
  intervalUnit: "month",
  intervalCount: 1,
  discount: { type: "none" },
  discountSteps: [],
  minDeliveries: null,
  maxDeliveries: null,
  setupFee: 0,
  minOrderValue: null,
  shipping: "normal",
  fixed: { days: [21], cutoffDays: 0 },
  prepaid: null,
};
const state = (over: Partial<BillingState> = {}): BillingState => ({
  status: "active",
  terms,
  deliveries: 1,
  prepaidThrough: null,
  endsAfterDelivery: null,
  ...over,
});
const at = (iso: string) => new Date(iso);

describe("nächste Lieferung und Ende", () => {
  it("zählt ab der Erstbestellung, nach Prepaid ab dem Block", () => {
    expect(nextDelivery({ deliveries: 1, prepaidThrough: null })).toBe(2);
    expect(nextDelivery({ deliveries: 1, prepaidThrough: 3 })).toBe(4);
    expect(nextDelivery({ deliveries: 5, prepaidThrough: 3 })).toBe(6);
  });

  it("gekündigt: Ende nach der vereinbarten Lieferung", () => {
    expect(isFinished(state({ status: "cancelled", endsAfterDelivery: 3, deliveries: 2 }))).toBe(
      false,
    );
    expect(isFinished(state({ status: "cancelled", endsAfterDelivery: 3, deliveries: 3 }))).toBe(
      true,
    );
    // Aktiv mit gesetztem Ende zählt nicht
    expect(isFinished(state({ endsAfterDelivery: 1, deliveries: 3 }))).toBe(false);
  });

  it("Geschenk-Prepaid endet nach dem Block, Prepaid für sich selbst läuft weiter", () => {
    const gift = { ...terms, prepaid: { deliveries: 3, after: "end" as const } };
    const self = { ...terms, prepaid: { deliveries: 3, after: "continue" as const } };
    expect(isFinished(state({ terms: gift, prepaidThrough: 3 }))).toBe(true);
    expect(isFinished(state({ terms: self, prepaidThrough: 3 }))).toBe(false);
  });

  it("befristet: Ende nach maxDeliveries", () => {
    const limited = { ...terms, maxDeliveries: 3 };
    expect(isFinished(state({ terms: limited, deliveries: 2 }))).toBe(false);
    expect(isFinished(state({ terms: limited, deliveries: 3 }))).toBe(true);
  });
});

describe("Stichtag (Regel 2)", () => {
  it("ohne Stichtag nie, sonst ab dem Berliner Tag", () => {
    const due = at("2027-03-21T05:00:00Z");
    expect(appBills(null, due)).toBe(false);
    expect(appBills("2027-03-21", due)).toBe(true);
    expect(appBills("2027-03-22", due)).toBe(false);
    // 23:30 UTC am 20. ist in Berlin schon der 21.
    expect(appBills("2027-03-21", at("2027-03-20T23:30:00Z"))).toBe(true);
  });
});

describe("Termine", () => {
  it("fester Termin: nächster 21., 06:00 Berliner Zeit, auch über die Zeitumstellung", () => {
    const next = nextBillingAfter(terms, at("2027-03-21T05:00:00Z"), at("2027-03-24T10:00:00Z"));
    expect(next.toISOString()).toBe("2027-04-21T04:00:00.000Z");
  });

  it("späte Zahlung überspringt vergangene Termine", () => {
    const next = nextBillingAfter(terms, at("2027-03-21T05:00:00Z"), at("2027-05-01T10:00:00Z"));
    expect(next.toISOString()).toBe("2027-05-21T04:00:00.000Z");
  });

  it("Intervall ohne feste Termine", () => {
    const weekly = { ...terms, fixed: null, intervalUnit: "week" as const, intervalCount: 2 };
    const next = nextBillingAfter(weekly, at("2027-01-04T09:00:00Z"), at("2027-01-05T00:00:00Z"));
    expect(next.toISOString()).toBe("2027-01-18T09:00:00.000Z");
  });

  it("Wiederholung nach Tagen ab dem Termin, frühestens in einer Stunde", () => {
    const due = at("2027-03-21T05:00:00Z");
    expect(retryAt([3, 7], due, 1, at("2027-03-21T06:00:00Z"))?.toISOString()).toBe(
      "2027-03-24T05:00:00.000Z",
    );
    expect(retryAt([3, 7], due, 2, at("2027-03-24T06:00:00Z"))?.toISOString()).toBe(
      "2027-03-28T05:00:00.000Z",
    );
    expect(retryAt([3, 7], due, 3, at("2027-03-28T06:00:00Z"))).toBeNull();
    expect(retryAt([1], due, 1, at("2027-03-25T00:00:00Z"))?.toISOString()).toBe(
      "2027-03-25T01:00:00.000Z",
    );
  });
});

describe("Betrag", () => {
  const line = { quantity: 1, basePrice: 1999, pendingPrice: null, pendingFrom: null };
  const due = at("2027-04-21T04:00:00Z");

  it("Staffel je Lieferung: erste Box gratis, ab der zweiten voller Preis", () => {
    const campaign = {
      ...terms,
      discount: { type: "percent" as const, value: 100 },
      discountSteps: [{ from: 2, discount: { type: "none" as const } }],
    };
    expect(cycleAmount([line], campaign, 1, due)).toBe(0);
    expect(cycleAmount([line], campaign, 2, due)).toBe(1999);
  });

  it("nach dem Prepaid-Block je Lieferung, Menge zählt", () => {
    const self = { ...terms, prepaid: { deliveries: 3, after: "continue" as const } };
    expect(cycleAmount([{ ...line, quantity: 2 }], self, 4, due)).toBe(3998);
  });

  it("angekündigter Preis ab seinem Stichtag, Rückhalterabatt für seine Lieferungen", () => {
    const pending = { ...line, pendingPrice: 2199, pendingFrom: at("2027-04-01T00:00:00Z") };
    expect(cycleAmount([pending], terms, 3, due)).toBe(2199);
    expect(cycleAmount([pending], terms, 3, at("2027-03-21T05:00:00Z"))).toBe(1999);
    const retention = { percent: 50, fromDelivery: 3, toDelivery: 3 };
    expect(cycleAmount([line], terms, 3, due, retention)).toBe(999);
    expect(cycleAmount([line], terms, 4, due, retention)).toBe(1999);
  });
});
