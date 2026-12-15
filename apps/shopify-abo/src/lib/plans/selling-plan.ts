import { describeInterval, type Discount, type PlanTerms } from "@bnz-abo/core";

/*
 * Abo-Plan der App → Selling-Plan-Gruppe in Shopify (eine Gruppe mit einem Plan je App-Plan).
 * Abbildung (Konzept §5):
 * - Feste Termine (Brandnooz: 21.) → Anker MONTHDAY, Bestellschluss → cutoff
 * - Prepaid n → Abrechnung alle n Intervalle, Lieferung jedes Intervall; Ende nach dem Block → maxCycles 1
 * - Mindestlaufzeit / Höchstdauer → minCycles / maxCycles
 * - Grundrabatt → Preisregel ab der 1. Lieferung, eine Staffel → zweite Regel „ab Zyklus n“
 * Shopify erlaubt höchstens zwei Preisregeln; mehr meldet sellingPlanIssues.
 * Prüfen im Entwicklungsshop (A2-Abnahme): Felder gegen die Admin-API 2026-10.
 */

export const INTERVAL = { day: "DAY", week: "WEEK", month: "MONTH", year: "YEAR" } as const;

type Adjustment =
  | { adjustmentType: "PERCENTAGE"; adjustmentValue: { percentage: number } }
  | { adjustmentType: "FIXED_AMOUNT" | "PRICE"; adjustmentValue: { fixedValue: string } };

export interface SellingPlanInput {
  name: string;
  options: string[];
  category: "SUBSCRIPTION";
  description?: string;
  billingPolicy: {
    recurring: {
      interval: string;
      intervalCount: number;
      anchors?: { type: "MONTHDAY"; day: number }[];
      minCycles?: number;
      maxCycles?: number;
    };
  };
  deliveryPolicy: {
    recurring: {
      interval: string;
      intervalCount: number;
      anchors?: { type: "MONTHDAY"; day: number }[];
      cutoff?: number;
      preAnchorBehavior?: "ASAP" | "NEXT";
    };
  };
  pricingPolicies: ({ fixed: Adjustment } | { recurring: Adjustment & { afterCycle: number } })[];
}

export interface SellingPlanIssue {
  field: string;
  message: string;
}

const euros = (cents: number) => (cents / 100).toFixed(2);

function adjustment(d: Discount): Adjustment {
  switch (d.type) {
    case "none":
      return { adjustmentType: "PERCENTAGE", adjustmentValue: { percentage: 0 } };
    case "percent":
      return { adjustmentType: "PERCENTAGE", adjustmentValue: { percentage: d.value } };
    case "amount":
      return { adjustmentType: "FIXED_AMOUNT", adjustmentValue: { fixedValue: euros(d.value) } };
    case "fixed":
      return { adjustmentType: "PRICE", adjustmentValue: { fixedValue: euros(d.value) } };
  }
}

/** Was Shopify an diesem Plan nicht abbilden kann (zusätzlich zu planIssues aus abo-core). */
export function sellingPlanIssues(terms: PlanTerms): SellingPlanIssue[] {
  const issues: SellingPlanIssue[] = [];
  const policies = (terms.trial ? 1 : 0) + 1 + terms.discountSteps.length;
  if (
    terms.discountSteps.length > 1 ||
    (terms.trial && terms.discountSteps.length > 0) ||
    policies > 2
  )
    issues.push({
      field: "discountSteps",
      message:
        "Shopify erlaubt nur zwei Preisstufen: Grundrabatt und eine Staffel (oder Probezeit).",
    });
  if (terms.fixed && terms.fixed.days.some((d) => d < 1 || d > 28))
    issues.push({ field: "fixedDays", message: "Feste Termine nur zwischen dem 1. und 28." });
  return issues;
}

export function toSellingPlanInput(terms: PlanTerms): SellingPlanInput {
  const interval = INTERVAL[terms.intervalUnit];
  const anchors = terms.fixed?.days.map((day) => ({ type: "MONTHDAY" as const, day }));
  const prepaid = terms.prepaid;

  const billing: SellingPlanInput["billingPolicy"]["recurring"] = {
    interval,
    intervalCount: terms.intervalCount * (prepaid?.deliveries ?? 1),
    ...(anchors ? { anchors } : {}),
  };
  if (prepaid) {
    if (prepaid.after === "end") billing.maxCycles = 1;
  } else {
    if (terms.minDeliveries) billing.minCycles = terms.minDeliveries;
    if (terms.maxDeliveries) billing.maxCycles = terms.maxDeliveries;
  }

  const pricingPolicies: SellingPlanInput["pricingPolicies"] = [];
  if (terms.trial) {
    pricingPolicies.push({ fixed: adjustment({ type: "percent", value: terms.trial.percent }) });
    pricingPolicies.push({ recurring: { ...adjustment(terms.discount), afterCycle: 1 } });
  } else {
    if (terms.discount.type !== "none" || terms.discountSteps.length > 0)
      pricingPolicies.push({ fixed: adjustment(terms.discount) });
    const step = terms.discountSteps[0];
    if (step)
      pricingPolicies.push({
        recurring: { ...adjustment(step.discount), afterCycle: step.from - 1 },
      });
  }

  return {
    name: terms.name,
    options: [terms.name],
    category: "SUBSCRIPTION",
    description: prepaid
      ? `${prepaid.deliveries} Lieferungen, ${describeInterval(terms.intervalUnit, terms.intervalCount)}`
      : describeInterval(terms.intervalUnit, terms.intervalCount),
    billingPolicy: { recurring: billing },
    deliveryPolicy: {
      recurring: {
        interval,
        intervalCount: terms.intervalCount,
        ...(anchors
          ? { anchors, preAnchorBehavior: "ASAP" as const, cutoff: terms.fixed!.cutoffDays }
          : {}),
      },
    },
    pricingPolicies,
  };
}
