import { describe, expect, it } from "vitest";
import {
  isDayString,
  monthlyValue,
  projectBillings,
  type ProjectionContract,
} from "./admin-rules.js";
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
const contract = (over: Partial<ProjectionContract> = {}): ProjectionContract => ({
  status: "active",
  terms,
  deliveries: 1,
  prepaidThrough: null,
  endsAfterDelivery: null,
  nextBillingAt: new Date("2027-01-21T05:00:00Z"),
  billingFrom: "2027-01-01",
  retentionDiscount: null,
  ...over,
});
const lines = [{ quantity: 1, basePrice: 2990, pendingPrice: null, pendingFrom: null }];
const until = new Date("2027-04-30T00:00:00Z");

describe("Vorausschau der Abbuchungen", () => {
  it("rechnet im Takt bis zum Ende des Zeitraums", () => {
    const list = projectBillings(contract(), lines, until, false);
    expect(list.map((p) => [p.delivery, p.date.toISOString().slice(0, 10), p.amount])).toEqual([
      [2, "2027-01-21", 2990],
      [3, "2027-02-21", 2990],
      [4, "2027-03-21", 2990],
      [5, "2027-04-21", 2990],
    ]);
  });

  it("lässt die Lieferung mit offenem Zyklus aus", () => {
    const list = projectBillings(contract(), lines, until, true);
    expect(list[0]?.delivery).toBe(3);
    expect(list[0]?.date.toISOString().slice(0, 10)).toBe("2027-02-21");
  });

  it("endet nach einer Kündigung und bei befristeten Abos", () => {
    expect(
      projectBillings(contract({ status: "cancelled", endsAfterDelivery: 3 }), lines, until, false),
    ).toHaveLength(2);
    expect(
      projectBillings(contract({ terms: { ...terms, maxDeliveries: 2 } }), lines, until, false),
    ).toHaveLength(1);
  });

  it("hat für pausierte und beendete Abos keine Termine", () => {
    expect(projectBillings(contract({ status: "paused" }), lines, until, false)).toEqual([]);
    expect(projectBillings(contract({ nextBillingAt: null }), lines, until, false)).toEqual([]);
  });

  it("markiert Termine vor dem Stichtag als Altplattform", () => {
    const list = projectBillings(contract({ billingFrom: "2027-03-21" }), lines, until, false);
    expect(list.map((p) => p.byApp)).toEqual([false, false, true, true]);
    expect(projectBillings(contract({ billingFrom: null }), lines, until, false)[0]?.byApp).toBe(
      false,
    );
  });

  it("rechnet den Rückhalterabatt für die betroffenen Lieferungen ein", () => {
    const list = projectBillings(
      contract({ retentionDiscount: { percent: 50, fromDelivery: 2, toDelivery: 2 } }),
      lines,
      until,
      false,
    );
    expect(list.map((p) => p.amount)).toEqual([1495, 2990, 2990, 2990]);
  });
});

describe("Monatswert (MRR)", () => {
  it("nimmt die nächste Abbuchung je Monat", () => {
    expect(monthlyValue(contract(), lines)).toBe(2990);
    const weekly = { ...terms, fixed: null, intervalUnit: "week" as const, intervalCount: 4 };
    expect(Math.round(monthlyValue(contract({ terms: weekly }), lines))).toBe(3239);
  });

  it("ist 0 ohne weitere Abbuchung", () => {
    expect(monthlyValue(contract({ status: "paused" }), lines)).toBe(0);
    expect(monthlyValue(contract({ status: "cancelled", endsAfterDelivery: 1 }), lines)).toBe(0);
  });
});

describe("Datumsfeld", () => {
  it("erkennt JJJJ-MM-TT", () => {
    expect(isDayString("2027-01-21")).toBe(true);
    expect(isDayString("2027-13-01")).toBe(false);
    expect(isDayString("21.01.2027")).toBe(false);
  });
});
