import type { PlanInput } from "@bnz-abo/db";

/*
 * Vorlage der Brandnooz-Pläne (Breakdown „Project Breakdown_30.11.26“, Zuordnung Blatt „Pläne App“).
 * Abbuchung immer am 21. für die Box des Folgemonats; Pausen höchstens 2 je Kalenderjahr.
 * Preise kommen aus Shopify (Variante) bzw. beim Umzug aus dem Bestandspreis – nicht vom Plan.
 * Offen: Mindestlaufzeit und Rabatt der Kampagnen-Pläne legt Brandnooz je Kampagne fest.
 */

const base: PlanInput = {
  name: "",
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
  gift: null,
  trial: null,
  active: true,
  isGift: false,
  pauseLimitPerYear: 2,
};

const prepaid = (n: number, gift: boolean): PlanInput => ({
  ...base,
  name: gift ? `Geschenk ${n} Monate` : `Prepaid ${n} Monate`,
  prepaid: { deliveries: n, after: gift ? "end" : "continue" },
  isGift: gift,
  // Prepaid ist bezahlt – Pausen erst danach (Altplattform: pausing_possible? = nicht prepaid)
  pauseLimitPerYear: gift ? 0 : 2,
});

export const BRANDNOOZ_PLANS: PlanInput[] = [
  { ...base, name: "Monatlich" },
  ...[3, 6, 12].map((n) => prepaid(n, false)),
  ...[3, 6, 12].map((n) => prepaid(n, true)),
  {
    ...base,
    name: "Kampagne: erste Box gratis",
    discount: { type: "percent", value: 100 },
    discountSteps: [{ from: 2, discount: { type: "none" } }],
    minDeliveries: 3,
    active: false,
  },
];
