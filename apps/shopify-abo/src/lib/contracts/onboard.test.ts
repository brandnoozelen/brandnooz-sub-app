import type { Plan } from "@bnz-abo/db";
import { describe, expect, it } from "vitest";
import { BRANDNOOZ_PLANS } from "../plans/brandnooz-plans";
import { prepareContract, type ShopifyContract } from "./onboard";
import { PROPERTY } from "./properties";

const PLAN_GID = "gid://shopify/SellingPlan/111";

function plan(index: number, over: Partial<Plan> = {}): Plan {
  const p = BRANDNOOZ_PLANS[index]!;
  return {
    id: "00000000-0000-0000-0000-000000000001",
    shopId: "s",
    name: p.name,
    intervalUnit: p.intervalUnit,
    intervalCount: p.intervalCount,
    discount: p.discount,
    discountSteps: p.discountSteps,
    minDeliveries: p.minDeliveries,
    maxDeliveries: p.maxDeliveries,
    gift: p.gift ?? null,
    trial: p.trial ?? null,
    fixed: p.fixed ?? null,
    prepaid: p.prepaid ?? null,
    isGift: p.isGift,
    pauseLimitPerYear: p.pauseLimitPerYear,
    active: true,
    position: 0,
    shopifyGroupGid: "gid://shopify/SellingPlanGroup/1",
    shopifyPlanGid: PLAN_GID,
    syncedAt: new Date(),
    syncError: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...over,
  };
}

function contract(
  attrs: Record<string, string>,
  orderedAt = "2027-01-10T12:00:00Z",
): ShopifyContract {
  const customAttributes = Object.entries(attrs).map(([key, value]) => ({ key, value }));
  return {
    id: "gid://shopify/SubscriptionContract/9",
    createdAt: orderedAt,
    status: "ACTIVE",
    nextBillingDate: "2027-01-21T00:00:00Z",
    customer: {
      id: "gid://shopify/Customer/5",
      defaultEmailAddress: { emailAddress: "k@example.com" },
    },
    originOrder: {
      id: "gid://shopify/Order/7",
      createdAt: orderedAt,
      email: "Kunde@Example.com",
      lineItems: {
        nodes: [
          {
            variant: { id: "gid://shopify/ProductVariant/3" },
            sellingPlan: { sellingPlanId: PLAN_GID },
            customAttributes,
          },
        ],
      },
    },
    lines: {
      nodes: [
        {
          id: "gid://shopify/SubscriptionLine/1",
          variantId: "gid://shopify/ProductVariant/3",
          title: "Classic Box",
          variantTitle: null,
          sku: "CB",
          quantity: 1,
          sellingPlanId: PLAN_GID,
          currentPrice: { amount: "19.99" },
          pricingPolicy: null,
          customAttributes: [],
        },
      ],
    },
  };
}

const settings = { puppyProtectionDays: 7, puppyProtectionMode: "shift", holidayRegion: "DE" };
const editionMonths = ["2027-01", "2027-02"];

describe("prepareContract", () => {
  it("Abnahme A3: nächste Ausgabe → erste Abbuchung am 21. des Folgemonats", () => {
    const current = prepareContract({
      shopify: contract({ [PROPERTY.edition]: "2027-01" }),
      plan: plan(0),
      settings,
      editionMonths,
    });
    const next = prepareContract({
      shopify: contract({ [PROPERTY.edition]: "2027-02" }),
      plan: plan(0),
      settings,
      editionMonths,
    });
    expect(current.nextBillingAt?.toISOString()).toBe("2027-01-21T05:00:00.000Z");
    expect(next.nextBillingAt?.toISOString()).toBe("2027-02-21T05:00:00.000Z");
    expect(next.contract).toMatchObject({
      email: "Kunde@Example.com",
      billingProvider: "shopify",
      billingFrom: "2027-01-10",
      startEdition: "2027-02",
      status: "active",
      lines: [{ variantGid: "gid://shopify/ProductVariant/3", basePrice: 1999, sku: "CB" }],
    });
  });

  it("unbekannte Ausgabe: Termin wie ohne Wahl, mit Warnung", () => {
    const r = prepareContract({
      shopify: contract({ [PROPERTY.edition]: "2030-01" }),
      plan: plan(0),
      settings,
      editionMonths,
    });
    expect(r.contract.startEdition).toBeNull();
    expect(r.nextBillingAt?.toISOString()).toBe("2027-01-21T05:00:00.000Z");
    expect(r.warnings[0]).toMatch(/Unbekannte Ausgabe/);
  });

  it("Welpenschutz verschiebt und steht im Verlauf", () => {
    const r = prepareContract({
      shopify: contract({ [PROPERTY.edition]: "2027-01" }, "2027-01-15T12:00:00Z"),
      plan: plan(0),
      settings,
      editionMonths,
    });
    expect(r.nextBillingAt?.toISOString()).toBe("2027-01-26T05:00:00.000Z");
    expect(r.contract.details).toMatchObject({
      puppyProtection: { regular: "2027-01-21T05:00:00.000Z" },
    });
  });

  it("Geschenk-Prepaid: Geschenkdaten, endet nach Lieferung 3, keine weitere Abbuchung", () => {
    const gift3 = BRANDNOOZ_PLANS.findIndex((p) => p.name === "Geschenk 3 Monate");
    const r = prepareContract({
      shopify: contract({
        [PROPERTY.edition]: "2027-02",
        [PROPERTY.giftEmail]: "beschenkt@example.com",
        [PROPERTY.giftMessage]: "Alles Gute!",
        [PROPERTY.giftFrom]: "Erika",
      }),
      plan: plan(gift3),
      settings,
      editionMonths,
    });
    expect(r.contract).toMatchObject({
      prepaidThrough: 3,
      endsAfterDelivery: 3,
      nextBillingAt: null,
      giftInfo: { recipientEmail: "beschenkt@example.com", message: "Alles Gute!", from: "Erika" },
    });
    expect(r.nextBillingAt).toBeNull();
  });

  it("Prepaid für sich: weiter am 21. nach dem Block (Sommerzeit: 06:00 = 04:00Z)", () => {
    const own6 = BRANDNOOZ_PLANS.findIndex((p) => p.name === "Prepaid 6 Monate");
    const r = prepareContract({
      shopify: contract({ [PROPERTY.edition]: "2027-02" }),
      plan: plan(own6),
      settings,
      editionMonths,
    });
    expect(r.nextBillingAt?.toISOString()).toBe("2027-07-21T04:00:00.000Z");
    expect(r.contract.endsAfterDelivery).toBeNull();
  });
});
