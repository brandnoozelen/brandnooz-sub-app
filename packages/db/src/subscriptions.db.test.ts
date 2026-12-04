import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, withShop } from "./client.js";
import { runMigrations } from "./migrations.js";
import {
  activateBilling,
  createContract,
  getContract,
  readPaymentRef,
  type NewContract,
} from "./queries/contracts.js";
import {
  createPlan,
  getPlan,
  planTerms,
  setPlanProducts,
  type PlanInput,
} from "./queries/plans.js";
import { saveShopToken } from "./queries/shops.js";
import { billingCycles, contracts, plans } from "./schema/index.js";
import { derivedKeyring } from "./secret-box.js";

const OWNER_URL =
  process.env.TEST_MIGRATION_DATABASE_URL ??
  "postgres://abo_owner:abo_owner@localhost:5432/abo_test";
const APP_URL =
  process.env.TEST_DATABASE_URL ?? "postgres://abo_app:abo_app@localhost:5432/abo_test";

const owner = createDb(OWNER_URL, { max: 1 });
const app = createDb(APP_URL, { max: 4 });
const keyring = derivedKeyring("test");
const run = randomUUID().slice(0, 8);
let shopA = "";
let shopB = "";

const monthly: PlanInput = {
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
  active: true,
  isGift: false,
  pauseLimitPerYear: 2,
};

const base = (over: Partial<NewContract> = {}): NewContract => ({
  email: "Max@Example.com",
  planId: null,
  terms: { ...monthly },
  billingProvider: "shopify",
  startedAt: new Date("2026-03-17T10:00:00Z"),
  nextBillingAt: new Date("2026-04-21T05:00:00Z"),
  lines: [
    {
      variantGid: "gid://shopify/ProductVariant/1",
      title: "Classic Box",
      quantity: 1,
      basePrice: 1999,
    },
  ],
  actor: "system",
  ...over,
});

beforeAll(async () => {
  await runMigrations(owner);
  shopA = await saveShopToken(
    app,
    { domain: `sa-${run}.myshopify.com`, accessToken: "a", scopes: "" },
    keyring,
  );
  shopB = await saveShopToken(
    app,
    { domain: `sb-${run}.myshopify.com`, accessToken: "b", scopes: "" },
    keyring,
  );
});

afterAll(async () => {
  await owner.$client.end();
  await app.$client.end();
});

describe("Pläne", () => {
  it("anlegen, Produkte zuordnen, Bedingungen lesen; fremder Shop sieht nichts", async () => {
    const id = await withShop(app, shopA, (tx) => createPlan(tx, shopA, monthly));
    await withShop(app, shopA, (tx) =>
      setPlanProducts(tx, shopA, id, [
        { productGid: "gid://shopify/Product/10", title: "Classic Box" },
      ]),
    );
    const plan = await withShop(app, shopA, (tx) => getPlan(tx, id));
    expect(planTerms(plan!)).toMatchObject({ name: "Classic monatlich", fixed: { days: [21] } });
    expect(plan!.pauseLimitPerYear).toBe(2);
    expect(await withShop(app, shopB, (tx) => getPlan(tx, id))).toBeNull();
  });

  it("Produkt und Variante zugleich ist verboten", async () => {
    const id = await withShop(app, shopA, (tx) => createPlan(tx, shopA, monthly));
    await expect(
      withShop(app, shopA, (tx) =>
        setPlanProducts(tx, shopA, id, [
          { productGid: "gid://shopify/Product/1", variantGid: "gid://shopify/ProductVariant/1" },
        ]),
      ),
    ).rejects.toThrow();
  });
});

describe("Verträge", () => {
  it("vergibt Nummern je Shop fortlaufend, auch gleichzeitig", async () => {
    const results = await Promise.all(
      [1, 2, 3].map(() => withShop(app, shopB, (tx) => createContract(tx, shopB, base(), keyring))),
    );
    expect(results.map((r) => r.number).sort()).toEqual([1, 2, 3]);
    const a = await withShop(app, shopA, (tx) => createContract(tx, shopA, base(), keyring));
    expect(a.number).toBe(1);
  });

  it("speichert die Zahlungsreferenz verschlüsselt und an den Vertrag gebunden", async () => {
    const ref = { provider: "gocardless" as const, customerId: "CU1", mandateId: "MD123" };
    const { id } = await withShop(app, shopA, (tx) =>
      createContract(
        tx,
        shopA,
        base({ billingProvider: "gocardless", paymentRef: ref, importRef: `rails:${run}` }),
        keyring,
      ),
    );
    const [raw] = await owner.execute<{ r: string }>(
      sql`select payment_ref_encrypted as r from contracts where id = ${id}`,
    );
    expect(raw!.r).not.toContain("MD123");
    const c = await withShop(app, shopA, (tx) => getContract(tx, id));
    expect(readPaymentRef(c!, keyring)).toEqual(ref);
    expect(c!.email).toBe("max@example.com");
    expect(c!.billingFrom).toBeNull();
  });

  it("derselbe Import legt kein zweites Abo an", async () => {
    const ref = `rails:dup-${run}`;
    await withShop(app, shopA, (tx) =>
      createContract(tx, shopA, base({ importRef: ref }), keyring),
    );
    await expect(
      withShop(app, shopA, (tx) => createContract(tx, shopA, base({ importRef: ref }), keyring)),
    ).rejects.toThrow();
  });

  it("Weg B ohne Zahlungsreferenz lässt sich nicht freischalten (Regel 2)", async () => {
    const { id } = await withShop(app, shopA, (tx) =>
      createContract(tx, shopA, base({ billingProvider: "adyen" }), keyring),
    );
    await expect(
      withShop(app, shopA, (tx) => activateBilling(tx, shopA, id, "2027-02-21")),
    ).rejects.toThrow();
    const ok = await withShop(app, shopA, (tx) =>
      createContract(
        tx,
        shopA,
        base({
          billingProvider: "adyen",
          paymentRef: { provider: "adyen", shopperReference: "55120", storedPaymentMethodId: "X" },
        }),
        keyring,
      ),
    );
    await withShop(app, shopA, (tx) => activateBilling(tx, shopA, ok.id, "2027-02-21"));
    const c = await withShop(app, shopA, (tx) => getContract(tx, ok.id));
    expect(c!.billingFrom).toBe("2027-02-21");
  });

  it("Referenz eines anderen Anbieters wird abgelehnt", async () => {
    await expect(
      withShop(app, shopA, (tx) =>
        createContract(
          tx,
          shopA,
          base({
            billingProvider: "adyen",
            paymentRef: { provider: "gocardless", customerId: null, mandateId: "MD1" },
          }),
          keyring,
        ),
      ),
    ).rejects.toThrow(/passt nicht/);
  });
});

describe("Abrechnungszyklen", () => {
  it("je Abo höchstens ein offener Zyklus, nie derselbe Zyklus doppelt", async () => {
    const { id } = await withShop(app, shopA, (tx) => createContract(tx, shopA, base(), keyring));
    const cycle = (n: number, status: "scheduled" | "paid" = "scheduled") => ({
      shopId: shopA,
      contractId: id,
      cycle: n,
      status,
      dueAt: new Date(),
      amount: 1999,
    });
    await withShop(app, shopA, (tx) => tx.insert(billingCycles).values(cycle(2)));
    await expect(
      withShop(app, shopA, (tx) => tx.insert(billingCycles).values(cycle(3))),
    ).rejects.toThrow();
    await expect(
      withShop(app, shopA, (tx) => tx.insert(billingCycles).values(cycle(2, "paid"))),
    ).rejects.toThrow();
    await withShop(app, shopA, (tx) =>
      tx.update(billingCycles).set({ status: "paid" }).where(eq(billingCycles.contractId, id)),
    );
    await withShop(app, shopA, (tx) => tx.insert(billingCycles).values(cycle(3)));
  });

  it("Zyklus für einen Vertrag eines anderen Shops scheitert", async () => {
    const { id } = await withShop(app, shopB, (tx) => createContract(tx, shopB, base(), keyring));
    await expect(
      withShop(app, shopA, (tx) =>
        tx
          .insert(billingCycles)
          .values({ shopId: shopA, contractId: id, cycle: 1, dueAt: new Date(), amount: 1 }),
      ),
    ).rejects.toThrow();
  });
});

describe("Löschen des Shops", () => {
  it("shop/redact entfernt Pläne und Verträge mit", async () => {
    const domain = `del-${run}.myshopify.com`;
    const shop = await saveShopToken(app, { domain, accessToken: "x", scopes: "" }, keyring);
    const planId = await withShop(app, shop, (tx) => createPlan(tx, shop, monthly));
    await withShop(app, shop, (tx) => createContract(tx, shop, base({ planId }), keyring));
    await owner.execute(sql`delete from shops where id = ${shop}`);
    const [p] = await owner.execute<{ n: number }>(
      sql`select count(*)::int as n from ${plans} where shop_id = ${shop}`,
    );
    const [c] = await owner.execute<{ n: number }>(
      sql`select count(*)::int as n from ${contracts} where shop_id = ${shop}`,
    );
    expect([p!.n, c!.n]).toEqual([0, 0]);
  });
});
