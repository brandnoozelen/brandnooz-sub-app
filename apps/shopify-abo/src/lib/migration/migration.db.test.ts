import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { migrateRows, readLegacyFile } from "@bnz-abo/core";
import {
  contracts,
  createDb,
  eq,
  importMigration,
  jobs,
  listBatches,
  migrationContracts,
  migrationMappings,
  plans,
  runMigrations,
  saveEditionMapping,
  saveOfferMapping,
  saveShopToken,
  startUndo,
  withShop,
  type Database,
} from "@bnz-abo/db";
import { derivedKeyring } from "@bnz-abo/db/secret-box";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Provider } from "../billing/providers/types";
import type { AdminClient } from "../shopify/admin-api";
import {
  MIGRATION_SHOPIFY_JOB,
  runMigrationRefs,
  runMigrationShopify,
  runMigrationUndo,
} from "./jobs";

/*
 * Abnahme A9 gegen abo_test mit nachgebildeter Admin-API: Vertrag in Shopify je Abo (Kunde,
 * PayPal-Vereinbarung, Markierung `_bnz_umzug`), Wiederholung findet den Vertrag, Prüfung der
 * Referenzen, Rückgängig storniert und löscht.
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
const digits = run.replace(/\D/g, "").slice(0, 3) || "7";
const V = "gid://shopify/ProductVariant/";
const template = readFileSync(
  new URL("../../../../../docs/umzug/abos-vorlage.csv", import.meta.url),
  "utf8",
).replaceAll(/\n(1\d{5}),/g, (_m, id: string) => `\n${id}${digits},`);

let shop = "";
let batchId = "";

interface Call {
  query: string;
  variables: Record<string, unknown>;
}

function fakeAdmin(options: { existing?: Record<string, string>; paypalFails?: boolean } = {}) {
  const calls: Call[] = [];
  let n = 0;
  const admin = {
    async graphql<T>(query: string, variables: Record<string, unknown> = {}) {
      calls.push({ query, variables });
      if (query.includes("AboMigrationCustomer(")) {
        const email = String(variables.email);
        const ref = options.existing?.[email];
        return {
          customerByIdentifier:
            email.startsWith("max") || ref
              ? {
                  id: `gid://shopify/Customer/${email.length}`,
                  subscriptionContracts: {
                    nodes: ref
                      ? [
                          {
                            id: "gid://shopify/SubscriptionContract/999",
                            lines: {
                              nodes: [{ customAttributes: [{ key: "_bnz_umzug", value: ref }] }],
                            },
                          },
                        ]
                      : [],
                  },
                }
              : null,
        } as T;
      }
      if (query.includes("AboMigrationCustomerCreate"))
        return {
          customerCreate: { customer: { id: `gid://shopify/Customer/5${++n}` }, userErrors: [] },
        } as T;
      if (query.includes("AboMigrationPaypal"))
        return {
          customerPaymentMethodPaypalBillingAgreementCreate: options.paypalFails
            ? { customerPaymentMethod: null, userErrors: [{ message: "Agreement unbekannt" }] }
            : {
                customerPaymentMethod: { id: "gid://shopify/CustomerPaymentMethod/pp" },
                userErrors: [],
              },
        } as T;
      if (query.includes("AboMigrationContract"))
        return {
          subscriptionContractAtomicCreate: {
            contract: { id: `gid://shopify/SubscriptionContract/${digits}${++n}` },
            userErrors: [],
          },
        } as T;
      if (query.includes("AboMigrationCancel"))
        return { subscriptionContractCancel: { userErrors: [] } } as T;
      throw new Error(`unerwartet: ${query.slice(0, 60)}`);
    },
  } as AdminClient;
  return { admin, calls };
}

async function importTemplate(paypalRoute: "shopify" | "paypal_direct", suffix: string) {
  const read = readLegacyFile(template);
  if (!read.ok) throw new Error(read.message);
  const maps = await withShop(app, shop, (tx) => migrationMappings(tx));
  const { items, report } = migrateRows(read.rows, { ...maps, today: "2027-01-15", paypalRoute });
  const renamed = items.map((i) => ({
    ...i,
    ref: `${i.ref}${suffix}`,
    legacyId: `${i.legacyId}${suffix}`,
  }));
  const r = await withShop(app, shop, (tx) =>
    importMigration(
      tx,
      shop,
      {
        cohort: suffix || "A",
        fileName: "abos.csv",
        paypalRoute,
        items: renamed,
        report,
        staffId: null,
      },
      keyring,
    ),
  );
  return r.batchId!;
}

beforeAll(async () => {
  await runMigrations(owner);
  shop = await saveShopToken(
    app,
    { domain: `migration-app-${run}.myshopify.com`, accessToken: "t", scopes: "" },
    keyring,
  );
  await withShop(app, shop, async (tx) => {
    const [plan] = await tx
      .insert(plans)
      .values({
        shopId: shop,
        name: "Classic",
        intervalUnit: "month",
        intervalCount: 1,
        shopifyPlanGid: `gid://shopify/SellingPlan/8${digits}`,
      })
      .returning({ id: plans.id });
    await saveEditionMapping(tx, shop, [
      { key: "12::mit-alkohol", target: { variantGid: `${V}1`, title: "Box", sku: "BOX" } },
      { key: "12:3:ohne-alkohol", target: { variantGid: `${V}2`, title: "Box Plus", sku: "BP" } },
    ]);
    await saveOfferMapping(tx, shop, [
      { offerId: "501", planId: plan!.id, sellingPlanGid: null },
      { offerId: "612", planId: plan!.id, sellingPlanGid: null },
    ]);
  });
  batchId = await importTemplate("shopify", "");
});

afterAll(async () => {
  await app.$client.end();
  await owner.$client.end();
});

describe("Shopify", () => {
  it("legt Kunde, PayPal-Zahlungsart und Vertrag an, markiert jede Position, leert die Adresse", async () => {
    const { admin, calls } = fakeAdmin();
    const result = await withShop(app, shop, (tx) =>
      runMigrationShopify(admin, tx, shop, { batchId }, keyring),
    );
    expect(result).toMatchObject({ created: 3, failed: 0, more: false });
    // max… gibt es schon in Shopify, die anderen beiden werden angelegt
    expect(calls.filter((c) => c.query.includes("AboMigrationCustomerCreate"))).toHaveLength(2);
    const paypal = calls.find((c) => c.query.includes("AboMigrationPaypal"))!;
    expect(paypal.variables.billingAgreementId).toBe("B-0EXAMPLE00000000");
    const creates = calls.filter((c) => c.query.includes("AboMigrationContract"));
    expect(creates).toHaveLength(3);
    const gc = creates[0]!.variables.input as {
      nextBillingDate: string;
      contract: Record<string, unknown>;
      lines: { line: Record<string, unknown> }[];
    };
    expect(gc.nextBillingDate).toBe("2027-02-21T05:00:00.000Z");
    expect(gc.contract.paymentMethodId).toBeUndefined();
    expect(gc.contract.deliveryMethod).toMatchObject({
      shipping: { address: { address1: "Musterstraße 1", zip: "10115", countryCode: "DE" } },
    });
    expect(gc.lines[0]!.line).toMatchObject({
      productVariantId: `${V}1`,
      currentPrice: "17.99",
      sellingPlanId: `gid://shopify/SellingPlan/8${digits}`,
      customAttributes: [{ key: "_bnz_umzug", value: `rails:100234${digits}` }],
    });
    const withPaypal = creates.find(
      (c) =>
        (c.variables.input as { contract: { paymentMethodId?: string } }).contract.paymentMethodId,
    );
    expect(withPaypal).toBeDefined();

    const rows = await withShop(app, shop, (tx) =>
      tx
        .select()
        .from(migrationContracts)
        .innerJoin(contracts, eq(contracts.id, migrationContracts.contractId))
        .where(eq(migrationContracts.batchId, batchId)),
    );
    for (const r of rows) {
      expect(r.migration_contracts).toMatchObject({
        shopifyState: "created",
        payloadEncrypted: null,
      });
      expect(r.contracts.shopifyContractGid).toMatch(/SubscriptionContract/);
      expect(r.contracts.billingFrom).toBeNull();
    }
  });

  it("Wiederholung findet den Vertrag über `_bnz_umzug`; abgelehnte PayPal-Vereinbarung = failed", async () => {
    const second = await importTemplate("shopify", "x");
    const { admin, calls } = fakeAdmin({
      existing: { "max.mustermann@example.com": `rails:100234${digits}x` },
      paypalFails: true,
    });
    const result = await withShop(app, shop, (tx) =>
      runMigrationShopify(admin, tx, shop, { batchId: second }, keyring),
    );
    expect(result).toMatchObject({ created: 2, failed: 1 });
    expect(calls.filter((c) => c.query.includes("AboMigrationContract"))).toHaveLength(1);
    const [overview] = (await withShop(app, shop, (tx) => listBatches(tx))).filter(
      (b) => b.id === second,
    );
    expect(overview!.shopify).toEqual({ created: 2, failed: 1 });
  });

  it("reiht sich bei vollem Block wieder ein", async () => {
    const queued = await withShop(app, shop, (tx) =>
      tx.select().from(jobs).where(eq(jobs.type, MIGRATION_SHOPIFY_JOB)),
    );
    expect(queued).toHaveLength(0);
  });
});

describe("Referenzen und Rückgängig", () => {
  it("prüft Weg-B-Referenzen beim Anbieter", async () => {
    const checked: string[] = [];
    const provider = {
      checkReference: (ref: { provider: string }) => {
        checked.push(ref.provider);
        return Promise.resolve(
          ref.provider === "adyen" ? { ok: false, reason: "Token fehlt" } : { ok: true },
        );
      },
    } as unknown as Provider;
    const result = await withShop(app, shop, (tx) =>
      runMigrationRefs(tx, shop, { batchId }, keyring, () => Promise.resolve(provider)),
    );
    expect(result).toMatchObject({ ok: 1, failed: 1 });
    expect(checked.sort()).toEqual(["adyen", "gocardless"]);
  });

  it("storniert in Shopify und löscht die Abos", async () => {
    await withShop(app, shop, (tx) => startUndo(tx, batchId));
    const { admin, calls } = fakeAdmin();
    const result = await withShop(app, shop, (tx) =>
      runMigrationUndo(admin, tx, shop, { batchId }),
    );
    expect(result).toEqual({ deleted: 3, done: true });
    expect(calls.filter((c) => c.query.includes("AboMigrationCancel"))).toHaveLength(3);
    const left = await withShop(app, shop, (tx) =>
      tx.select().from(migrationContracts).where(eq(migrationContracts.batchId, batchId)),
    );
    expect(left).toHaveLength(0);
  });
});
