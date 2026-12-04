import { planIssues } from "@bnz-abo/core";
import { describe, expect, it } from "vitest";
import { BRANDNOOZ_PLANS } from "./brandnooz-plans";
import { sellingPlanIssues, toSellingPlanInput } from "./selling-plan";

describe("Brandnooz-Pläne", () => {
  it.each(BRANDNOOZ_PLANS.map((p) => [p.name, p] as const))(
    "%s ist gültig und in Shopify abbildbar",
    (_n, plan) => {
      expect(planIssues(plan)).toEqual([]);
      expect(sellingPlanIssues(plan)).toEqual([]);
      expect(toSellingPlanInput(plan).billingPolicy.recurring.anchors).toEqual([
        { type: "MONTHDAY", day: 21 },
      ]);
    },
  );

  it("Geschenke enden nach dem Block, Prepaid für sich läuft weiter", () => {
    const byName = Object.fromEntries(BRANDNOOZ_PLANS.map((p) => [p.name, p]));
    expect(byName["Geschenk 6 Monate"]!.prepaid).toEqual({ deliveries: 6, after: "end" });
    expect(byName["Prepaid 6 Monate"]!.prepaid).toEqual({ deliveries: 6, after: "continue" });
    expect(new Set(BRANDNOOZ_PLANS.map((p) => p.name)).size).toBe(BRANDNOOZ_PLANS.length);
  });
});
