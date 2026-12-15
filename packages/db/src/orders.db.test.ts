import { randomUUID } from "node:crypto";
import { DEFAULT_COOL, type PlanTerms } from "@bnz-abo/core";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, withShop, type Database } from "./client.js";
import { runMigrations } from "./migrations.js";
import { createContract } from "./queries/contracts.js";
import {
  listCoolPackages,
  listVouchers,
  mailVouchersWhenComplete,
  markVoucherCreated,
  openVouchers,
  orderContext,
  orderModuleSettings,
  planCoolVouchers,
  saveCoolPackages,
  saveCoolSettings,
  voucherCounts,
} from "./queries/orders.js";
import { saveShopToken } from "./queries/shops.js";
import { billingCycles, mails, plans, shopSettings } from "./schema/index.js";
import { derivedKeyring } from "./secret-box.js";

/* Bestell-Tags und Cool-Gutscheine (A8) gegen abo_test, als App-Rolle. */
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
const NOW = new Date("2027-02-03T10:00:00Z");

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
let codes = 0;
const makeCode = (prefix: string) => `${prefix}-${run}-${++codes}`;

beforeAll(async () => {
  await runMigrations(owner);
  shop = await saveShopToken(
    app,
    { domain: `orders-${run}.myshopify.com`, accessToken: "t", scopes: "" },
    keyring,
  );
});

afterAll(async () => {
  await app.$client.end();
  await owner.$client.end();
});

describe("Einstellungen", () => {
  it("Vorgaben für ältere Zeilen ohne neue Felder", async () => {
    const s = await withShop(app, shop, (tx) => orderModuleSettings(tx, shop));
    expect(s.tags.newCustomer).toBe("Neukunde");
    expect(s.cool).toEqual(DEFAULT_COOL);
    // Gespeichert ohne ein Feld (z. B. ältere Version): Vorgabe ergänzt
    await withShop(app, shop, (tx) =>
      tx.update(shopSettings).set({ orderTags: { newCustomer: "Neu" } as never }),
    );
    const t = await withShop(app, shop, (tx) => orderModuleSettings(tx, shop));
    expect(t.tags).toMatchObject({ newCustomer: "Neu", prime: "Prime" });
    expect(t.tags.primeSource.customerTag).toBe("prime");
  });
});

describe("Zuordnung einer Bestellung", () => {
  it("Abo über den Zyklus, laufendes Abo des Kunden, Geschenk-Plan", async () => {
    const customer = `gid://shopify/Customer/${run.replace(/\D/g, "")}1`;
    const { id } = await withShop(app, shop, (tx) =>
      createContract(
        tx,
        shop,
        {
          email: `o-${run}@example.com`,
          shopifyCustomerGid: customer,
          planId: null,
          terms: { ...terms, prepaid: { deliveries: 3, after: "end" } } as PlanTerms,
          billingProvider: "shopify",
          billingFrom: "2027-01-01",
          startedAt: NOW,
          nextBillingAt: NOW,
          lines: [{ variantGid: "v", title: "Box", quantity: 1, basePrice: 100 }],
          actor: "system",
        },
        keyring,
      ),
    );
    const orderGid = `gid://shopify/Order/${run}1`;
    await withShop(app, shop, (tx) =>
      tx.insert(billingCycles).values({
        shopId: shop,
        contractId: id,
        cycle: 2,
        dueAt: NOW,
        amount: 100,
        status: "paid",
        shopifyOrderGid: orderGid,
      }),
    );
    await withShop(app, shop, (tx) =>
      tx.insert(plans).values({
        shopId: shop,
        name: "Geschenk 3",
        intervalUnit: "month",
        intervalCount: 1,
        isGift: true,
        shopifyPlanGid: `gid://shopify/SellingPlan/${run}`,
      }),
    );
    const ctx = await withShop(app, shop, (tx) =>
      orderContext(tx, { orderGid, contractId: null, customerGid: customer, sellingPlanGids: [] }),
    );
    expect(ctx).toEqual({
      contract: { id, gift: true },
      customerSubscribed: true,
      giftPlan: false,
    });
    const other = await withShop(app, shop, (tx) =>
      orderContext(tx, {
        orderGid: "gid://shopify/Order/0",
        contractId: null,
        customerGid: "gid://shopify/Customer/0",
        sellingPlanGids: [`gid://shopify/SellingPlan/${run}`],
      }),
    );
    expect(other).toEqual({ contract: null, customerSubscribed: false, giftPlan: true });
  });
});

describe("Cool-Gutscheine", () => {
  it("je Box ein Code, kein zweiter Satz bei erneutem Lauf, Mail erst wenn alle angelegt", async () => {
    await withShop(app, shop, (tx) =>
      saveCoolPackages(tx, shop, [
        { variantGid: "gid://shopify/ProductVariant/2", title: "Cool 2", vouchers: 2 },
        { variantGid: "gid://shopify/ProductVariant/3", title: "Cool 3", vouchers: 3 },
      ]),
    );
    expect(await withShop(app, shop, (tx) => listCoolPackages(tx))).toHaveLength(2);
    await withShop(app, shop, (tx) =>
      saveCoolSettings(tx, shop, {
        ...DEFAULT_COOL,
        collectionGid: "gid://shopify/Collection/1",
        voucherValue: 2499,
      }),
    );
    const order = {
      orderGid: `gid://shopify/Order/${run}9`,
      orderName: "#1042",
      customerGid: "gid://shopify/Customer/5",
      email: `Cool-${run}@Example.com`,
      purchasedAt: NOW,
      lines: [
        { variantGid: "gid://shopify/ProductVariant/3", quantity: 1 },
        { variantGid: "gid://shopify/ProductVariant/2", quantity: 1 },
        { variantGid: "gid://shopify/ProductVariant/99", quantity: 4 },
      ],
    };
    const first = await withShop(app, shop, (tx) => planCoolVouchers(tx, shop, order, makeCode));
    expect(first).toEqual({ total: 5, open: 5 });
    const again = await withShop(app, shop, (tx) => planCoolVouchers(tx, shop, order, makeCode));
    expect(again).toEqual({ total: 5, open: 5 });

    const open = await withShop(app, shop, (tx) => openVouchers(tx, order.orderGid));
    expect(open).toHaveLength(5);
    expect(open[0]).toMatchObject({
      email: `cool-${run}@example.com`,
      amount: 2499,
      expiresAt: new Date("2030-02-03T22:59:59Z"),
    });
    for (const v of open.slice(0, 4))
      await withShop(app, shop, (tx) =>
        markVoucherCreated(tx, v.id, `gid://d/${v.position}`, 2499),
      );
    expect(
      await withShop(app, shop, (tx) => mailVouchersWhenComplete(tx, shop, order.orderGid)),
    ).toBe(false);
    await withShop(app, shop, (tx) => markVoucherCreated(tx, open[4]!.id, "gid://d/5", 2499));
    expect(
      await withShop(app, shop, (tx) => mailVouchersWhenComplete(tx, shop, order.orderGid)),
    ).toBe(true);
    expect(
      await withShop(app, shop, (tx) => mailVouchersWhenComplete(tx, shop, order.orderGid)),
    ).toBe(false);
    const [mail] = await withShop(app, shop, (tx) =>
      tx
        .select()
        .from(mails)
        .where(eq(mails.key, `cool:${order.orderGid}`)),
    );
    expect((mail?.data.codes as string[]).length).toBe(5);

    expect(await withShop(app, shop, (tx) => listVouchers(tx, { q: "#1042" }))).toHaveLength(5);
    expect((await withShop(app, shop, (tx) => voucherCounts(tx))).created).toBe(5);
  });

  it("ohne Cool-Paket keine Gutscheine", async () => {
    const r = await withShop(app, shop, (tx) =>
      planCoolVouchers(
        tx,
        shop,
        {
          orderGid: `gid://shopify/Order/${run}8`,
          orderName: "#1",
          customerGid: "gid://shopify/Customer/5",
          email: "x@example.com",
          purchasedAt: NOW,
          lines: [{ variantGid: "gid://shopify/ProductVariant/99", quantity: 1 }],
        },
        makeCode,
      ),
    );
    expect(r).toEqual({ total: 0, open: 0 });
  });
});
