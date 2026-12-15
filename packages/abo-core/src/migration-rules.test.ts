import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  datesUntil,
  editionKey,
  migrateRows,
  parseCsv,
  readEditionMapping,
  readLegacyFile,
  readOfferMapping,
  type LegacyRow,
  type MigrationContext,
} from "./migration-rules.js";
import { atBerlinDay, berlinDay, type PlanTerms } from "./subscription-rules.js";

const template = readFileSync(
  new URL("../../../docs/umzug/abos-vorlage.csv", import.meta.url),
  "utf8",
);

const terms: PlanTerms = {
  name: "Classic Box monatlich",
  intervalUnit: "month",
  intervalCount: 1,
  discount: { type: "percent", value: 10 },
  discountSteps: [],
  minDeliveries: null,
  maxDeliveries: null,
  setupFee: 0,
  minOrderValue: null,
  shipping: "normal",
  fixed: { days: [21], cutoffDays: 0 },
  prepaid: null,
};

const V = "gid://shopify/ProductVariant/";
const ctx = (over: Partial<MigrationContext> = {}): MigrationContext => ({
  editions: new Map([
    [editionKey("12", "", false), { variantGid: `${V}1`, title: "Box", sku: "BOX" }],
    [
      editionKey("12", "3", true),
      { variantGid: `${V}2`, title: "Box Plus ohne Alkohol", sku: "BOXP-OA" },
    ],
  ]),
  offers: new Map([
    ["501", { planId: "11111111-1111-1111-1111-111111111111", terms, isGift: false }],
    ["612", { planId: "22222222-2222-2222-2222-222222222222", terms, isGift: false }],
  ]),
  today: "2027-01-15",
  paypalRoute: "shopify",
  ...over,
});

function rows(): LegacyRow[] {
  const r = readLegacyFile(template);
  if (!r.ok) throw new Error(r.message);
  return r.rows;
}

describe("CSV", () => {
  it("liest Anführungszeichen, Kommas im Feld, CRLF und BOM", () => {
    expect(parseCsv('﻿a,b\r\n"x, ""y""",z\n\n')).toEqual([
      ["a", "b"],
      ['x, "y"', "z"],
    ]);
  });

  it("meldet fehlende Spalten", () => {
    const r = readLegacyFile("legacy_subscription_id,status\n1,running\n");
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.message).toMatch(/Es fehlen Spalten/);
  });
});

describe("Vorlage der Altplattform", () => {
  it("übersetzt GoCardless, Adyen-Prepaid und gekündigtes PayPal-Abo", () => {
    const { items, report } = migrateRows(rows(), ctx());
    expect(report).toMatchObject({ rows: 3, ok: 3, errors: 0, skipped: 0 });
    const [gc, adyen, paypal] = items;

    expect(gc).toMatchObject({
      ref: "rails:100234",
      provider: "gocardless",
      paymentRef: {
        provider: "gocardless",
        customerId: "CU000EXAMPLE1",
        mandateId: "MD000EXAMPLE1",
      },
      status: "active",
      deliveries: 20,
      pausesInYear: 1,
      pauseYear: 2027,
      line: { variantGid: `${V}1`, basePrice: 1799 },
    });
    // Bestandspreis ohne weiteren Rabatt, Mindestlaufzeit aus dem Export
    expect(gc!.terms.discount).toEqual({ type: "none" });
    expect(gc!.terms.minDeliveries).toBe(6);
    expect(gc!.nextBillingAt?.toISOString()).toBe("2027-02-21T05:00:00.000Z");

    // Prepaid 6, 4 offen, endet danach: keine Abbuchung mehr, Warnung zum Versand
    expect(adyen).toMatchObject({
      provider: "adyen",
      line: { variantGid: `${V}2`, basePrice: 2499 },
      prepaidThrough: 6,
      remainingPrepaid: 4,
      endsAfterDelivery: 6,
      nextBillingAt: null,
    });
    expect(adyen!.paymentRef).toMatchObject({
      shopperReference: "61002",
      paymentMethodType: "scheme",
    });
    expect(adyen!.billing?.city).toBe("Dresden");
    expect(report.warnings.some((w) => w.legacyId === "100877")).toBe(true);

    // Gekündigt zum 20.04.: Lieferungen 21.02. und 21.03., danach Ende (12 Mindestlaufzeit erfüllt)
    expect(paypal).toMatchObject({
      provider: "shopify",
      paypalAgreementId: "B-0EXAMPLE00000000",
      paymentRef: null,
      status: "cancelled",
      endsAfterDelivery: 12,
      cancelReason: "Produkte nicht neu genug",
    });
    expect(paypal!.shipping.address2).toBe("Packstation 101, Postnr. 12345678");
    expect(report.byGroup).toEqual({
      "gocardless:active": 1,
      "adyen:active": 1,
      "shopify:cancelled": 1,
    });
    expect(report.amount).toBe(1799 + 1999);
  });

  it("PayPal direkt: Referenz für Weg B", () => {
    const { items } = migrateRows(rows(), ctx({ paypalRoute: "paypal_direct" }));
    expect(items[2]).toMatchObject({
      provider: "paypal_direct",
      paymentRef: { provider: "paypal_direct", billingAgreementId: "B-0EXAMPLE00000000" },
      paypalAgreementId: null,
    });
  });

  it("Fehler und Übersprungene je Zeile", () => {
    const base = rows();
    const variant = (over: Partial<LegacyRow>, id: string): LegacyRow => ({
      ...base[0]!,
      ...over,
      legacy_subscription_id: id,
    });
    const { report } = migrateRows(
      [
        variant({}, "1"),
        variant({}, "1"),
        variant({ status: "withdrawn" }, "2"),
        variant({ offer_id: "999" }, "3"),
        variant({ next_charge_date: "2027-01-01" }, "4"),
        variant({ ship_country_code: "CH" }, "5"),
        variant({ gocardless_mandate_id: "" }, "6"),
        variant({ payment_profile_status: "revoked" }, "7"),
        variant(
          { status: "cancelled", cancelled_on: "2027-01-20", minimum_versions_quantity: "6" },
          "8",
        ),
      ],
      ctx(),
    );
    expect(report.ok).toBe(1);
    expect(report.skipped).toBe(2);
    expect(report.problems.map((p) => p.legacyId)).toEqual(["1", "3", "4", "5", "6", "7"]);
    expect(report.problems[0]!.message).toMatch(/doppelt/);
  });
});

describe("Termine", () => {
  it("zählt feste Termine bis zum Kündigungsdatum", () => {
    const first = atBerlinDay("2027-02-21", new Date("2026-01-01T05:00:00Z"))!;
    expect(berlinDay(first)).toBe("2027-02-21");
    expect(datesUntil(terms, first, "2027-04-20")).toBe(2);
    expect(datesUntil(terms, first, "2027-04-21")).toBe(3);
    expect(datesUntil(terms, first, "2027-02-20")).toBe(0);
  });
});

describe("Zuordnungsdateien", () => {
  it("Varianten: leere Ziele überspringen, falsche GID melden", () => {
    const r = readEditionMapping(
      [
        "edition_id,edition_name,edition_type,edition_upgrade_id,edition_upgrade_name,exclude_alcohol,aktive_abos,ziel_produkt,ziel_variante,shopify_product_gid,shopify_variant_gid,sku,status,anmerkung",
        `12,brandnooz Box,,,,false,100,Box,Standard,,${V}7,BOX,,`,
        "12,brandnooz Box,,3,Plus,true,4,,,,,,,",
        "13,X,,,,false,1,,,,123,,,",
      ].join("\n"),
    );
    expect(r.entries).toEqual([
      {
        key: "12::mit-alkohol",
        target: { variantGid: `${V}7`, title: "Box – Standard", sku: "BOX" },
      },
    ]);
    expect(r.problems).toHaveLength(1);
  });

  it("Angebote: Plan-ID oder Selling Plan", () => {
    const r = readOfferMapping(
      [
        "offer_id,offer_name,app_plan_id,shopify_selling_plan_gid",
        "501,Classic,11111111-1111-1111-1111-111111111111,",
        "612,Prepaid,,gid://shopify/SellingPlan/5",
        "700,Offen,,",
      ].join("\n"),
    );
    expect(r.entries).toHaveLength(2);
    expect(r.entries[1]).toEqual({
      offerId: "612",
      planId: null,
      sellingPlanGid: "gid://shopify/SellingPlan/5",
    });
  });
});
