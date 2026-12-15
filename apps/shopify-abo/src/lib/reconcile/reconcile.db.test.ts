import { randomUUID } from "node:crypto";
import type { PlanTerms } from "@bnz-abo/core";
import {
  billingCycles,
  createContract,
  createDb,
  eq,
  getReconcileRun,
  mails,
  runMigrations,
  saveShopToken,
  shopSettings,
  withShop,
  type Database,
} from "@bnz-abo/db";
import { derivedKeyring } from "@bnz-abo/db/secret-box";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Provider } from "../billing/providers/types";
import type { AdminClient } from "../shopify/admin-api";
import { berlinHour, runReconcile } from "./jobs";

/*
 * Abnahme A10 (Abgleich) gegen abo_test mit nachgebildeter Admin-API und Anbietern: Verträge
 * seitenweise, Bestellungen der letzten Tage, GoCardless-Liste, Adyen ohne Abfrage, Mail an
 * alertEmail. Der Abgleich ändert kein Abo.
 */
const owner = createDb(
  process.env.TEST_MIGRATION_DATABASE_URL ??
    "postgres://abo_owner:abo_owner@localhost:5432/abo_test",
  { max: 1 },
);
const app: Database = createDb(
  process.env.TEST_DATABASE_URL ?? "postgres://abo_app:abo_app@localhost:5432/abo_test",
  { max: 4 },
);
const keyring = derivedKeyring("test");
const run = randomUUID().slice(0, 8);
const NOW = new Date("2027-01-23T07:00:00Z");
const C = "gid://shopify/SubscriptionContract/";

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

let shop = "";
let shopifyId = "";
let gcId = "";

beforeAll(async () => {
  await runMigrations(owner);
  shop = await saveShopToken(
    app,
    { domain: `abgleich-app-${run}.myshopify.com`, accessToken: "t", scopes: "" },
    keyring,
  );
  await withShop(app, shop, async (tx) => {
    await tx.insert(shopSettings).values({ shopId: shop, alertEmail: "abo@brandnooz.de" });
    const base = {
      email: "kunde@example.com",
      planId: null,
      terms,
      billingFrom: "2027-01-01",
      startedAt: new Date("2026-10-21T05:00:00Z"),
      nextBillingAt: new Date("2027-02-21T05:00:00Z"),
      deliveries: 4,
      lines: [
        {
          variantGid: "gid://shopify/ProductVariant/1",
          title: "Box",
          quantity: 1,
          basePrice: 1990,
        },
      ],
      actor: "system" as const,
    };
    shopifyId = (
      await createContract(
        tx,
        shop,
        { ...base, billingProvider: "shopify", shopifyContractGid: `${C}1${run}` },
        keyring,
      )
    ).id;
    gcId = (
      await createContract(
        tx,
        shop,
        {
          ...base,
          billingProvider: "gocardless",
          shopifyContractGid: `${C}2${run}`,
          paymentRef: { provider: "gocardless", customerId: "CU1", mandateId: "MD1" },
        },
        keyring,
      )
    ).id;
    const paid = {
      shopId: shop,
      cycle: 4,
      status: "paid" as const,
      dueAt: new Date("2027-01-21T05:00:00Z"),
      amount: 1990,
      paidAt: new Date("2027-01-21T05:10:00Z"),
      orderSyncedAt: new Date("2027-01-21T05:20:00Z"),
    };
    await tx.insert(billingCycles).values([
      { ...paid, contractId: shopifyId, shopifyOrderGid: `gid://shopify/Order/1${run}` },
      {
        ...paid,
        contractId: gcId,
        shopifyOrderGid: `gid://shopify/Order/2${run}`,
        providerPaymentId: "PM1",
      },
    ]);
  });
});

afterAll(async () => {
  await app.$client.end();
  await owner.$client.end();
});

function fakeAdmin() {
  const queries: string[] = [];
  const admin = {
    async graphql<T>(query: string, variables: Record<string, unknown> = {}) {
      queries.push(
        query.includes("AboReconcileContracts") ? `contracts:${String(variables.after)}` : "orders",
      );
      if (query.includes("AboReconcileContracts"))
        return (
          variables.after
            ? {
                subscriptionContracts: {
                  nodes: [
                    {
                      id: `${C}2${run}`,
                      status: "ACTIVE",
                      nextBillingDate: "2027-02-21T05:00:00Z",
                    },
                  ],
                  pageInfo: { hasNextPage: false, endCursor: null },
                },
              }
            : {
                subscriptionContracts: {
                  nodes: [{ id: `${C}1${run}`, status: "PAUSED", nextBillingDate: null }],
                  pageInfo: { hasNextPage: true, endCursor: "seite2" },
                },
              }
        ) as T;
      const ids = variables.ids as string[];
      return {
        nodes: ids.map((id) => ({
          id,
          displayFinancialStatus: "PAID",
          tags: id.includes(`/1${run}`) ? ["payment-ok"] : [],
          cancelledAt: null,
        })),
      } as T;
    },
  } as AdminClient;
  return { admin, queries };
}

describe("runReconcile", () => {
  it("vergleicht mit Shopify und GoCardless, speichert den Lauf und meldet per Mail", async () => {
    const { admin, queries } = fakeAdmin();
    const lookups: { since: string; paymentIds: string[] }[] = [];
    const gocardless = {
      lookupPayments: (input: { since: string; paymentIds: string[] }) => {
        lookups.push(input);
        return Promise.resolve([
          { paymentId: "PM1", key: `${gcId}:4:1`, status: "chargeback", amount: 1990 },
        ]);
      },
    } as unknown as Provider;

    const result = await withShop(app, shop, (tx) =>
      runReconcile(admin, tx, shop, { kind: "daily" }, () => Promise.resolve(gocardless), NOW),
    );
    expect(queries).toEqual(["contracts:null", "contracts:seite2", "orders"]);
    expect(lookups).toEqual([{ since: "2027-01-13", paymentIds: ["PM1"] }]);
    expect(result).toMatchObject({ findings: 3, errors: 2, mailed: true });

    await withShop(app, shop, async (tx) => {
      const stored = await getReconcileRun(tx, String(result.runId));
      expect(stored?.summary).toEqual({
        shopify_status: 1,
        bestellung_ohne_payment_ok: 1,
        anbieter_ruecklastschrift: 1,
      });
      expect(stored?.checked).toMatchObject({
        contracts: 2,
        shopify: 2,
        orders: 2,
        payments: { gocardless: 1 },
      });
      const [mail] = await tx.select().from(mails).where(eq(mails.template, "reconcile_alert"));
      expect(mail?.recipient).toBe("abo@brandnooz.de");
      // Nichts geändert
      const cycles = await tx
        .select()
        .from(billingCycles)
        .where(eq(billingCycles.contractId, gcId));
      expect(cycles[0]?.chargedBackAt).toBeNull();
    });
  });

  it("Shopify nicht erreichbar: Lauf als fehlgeschlagen gespeichert, Anbieter fehlt als Hinweis", async () => {
    const admin = {
      graphql: () => Promise.reject(new Error("Token ungültig (401)")),
    } as unknown as AdminClient;
    const result = await withShop(app, shop, (tx) =>
      runReconcile(
        admin,
        tx,
        shop,
        { kind: "manual" },
        () => Promise.reject(new Error("Zugang fehlt")),
        NOW,
      ),
    );
    expect(result).toMatchObject({ mailed: false, notes: 3 });
    const stored = await withShop(app, shop, (tx) => getReconcileRun(tx, String(result.runId)));
    expect(stored?.status).toBe("failed");
    expect(stored?.error).toContain("Token ungültig");
    expect(stored?.checked?.notes).toEqual([
      "Shopify-Verträge nicht abgefragt: Token ungültig (401)",
      "Shopify-Bestellungen nicht abgefragt: Token ungültig (401)",
      "GoCardless nicht abgefragt: Zugang fehlt",
    ]);
  });

  it("Berliner Stunde für den Morgenlauf", () => {
    expect(berlinHour(new Date("2027-01-23T05:30:00Z"))).toBe(6);
    expect(berlinHour(new Date("2027-07-23T03:30:00Z"))).toBe(5);
  });
});
