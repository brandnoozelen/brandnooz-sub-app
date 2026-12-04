import type { PlanTerms } from "@bnz-abo/core";
import { describe, expect, it } from "vitest";
import { sellingPlanIssues, toSellingPlanInput } from "./selling-plan";

const monthly: PlanTerms = {
  name: "Classic monatlich",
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
};

describe("toSellingPlanInput", () => {
  it("monatlich am 21., ohne Rabatt", () => {
    const p = toSellingPlanInput(monthly);
    expect(p.billingPolicy.recurring).toEqual({
      interval: "MONTH",
      intervalCount: 1,
      anchors: [{ type: "MONTHDAY", day: 21 }],
    });
    expect(p.deliveryPolicy.recurring).toMatchObject({
      anchors: [{ type: "MONTHDAY", day: 21 }],
      cutoff: 0,
    });
    expect(p.pricingPolicies).toEqual([]);
  });

  it("Prepaid 6 für sich: Abrechnung alle 6 Monate, Lieferung monatlich, kein Ende", () => {
    const p = toSellingPlanInput({ ...monthly, prepaid: { deliveries: 6, after: "continue" } });
    expect(p.billingPolicy.recurring).toMatchObject({ interval: "MONTH", intervalCount: 6 });
    expect(p.billingPolicy.recurring.maxCycles).toBeUndefined();
    expect(p.deliveryPolicy.recurring.intervalCount).toBe(1);
  });

  it("Geschenk Prepaid 3 endet nach dem Block", () => {
    const p = toSellingPlanInput({ ...monthly, prepaid: { deliveries: 3, after: "end" } });
    expect(p.billingPolicy.recurring).toMatchObject({ intervalCount: 3, maxCycles: 1 });
  });

  it("Mindestlaufzeit 6, erste Box gratis, danach regulär", () => {
    const p = toSellingPlanInput({
      ...monthly,
      minDeliveries: 6,
      discount: { type: "percent", value: 100 },
      discountSteps: [{ from: 2, discount: { type: "none" } }],
    });
    expect(p.billingPolicy.recurring.minCycles).toBe(6);
    expect(p.pricingPolicies).toEqual([
      { fixed: { adjustmentType: "PERCENTAGE", adjustmentValue: { percentage: 100 } } },
      {
        recurring: {
          adjustmentType: "PERCENTAGE",
          adjustmentValue: { percentage: 0 },
          afterCycle: 1,
        },
      },
    ]);
  });

  it("Festpreis in Euro", () => {
    const p = toSellingPlanInput({ ...monthly, discount: { type: "fixed", value: 1799 } });
    expect(p.pricingPolicies).toEqual([
      { fixed: { adjustmentType: "PRICE", adjustmentValue: { fixedValue: "17.99" } } },
    ]);
  });
});

describe("sellingPlanIssues", () => {
  it("mehr als eine Staffel geht in Shopify nicht", () => {
    const issues = sellingPlanIssues({
      ...monthly,
      discountSteps: [
        { from: 2, discount: { type: "percent", value: 10 } },
        { from: 4, discount: { type: "percent", value: 20 } },
      ],
    });
    expect(issues.map((i) => i.field)).toEqual(["discountSteps"]);
    expect(sellingPlanIssues(monthly)).toEqual([]);
  });
});
