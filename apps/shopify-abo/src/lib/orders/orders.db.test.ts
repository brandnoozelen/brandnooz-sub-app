import { randomUUID } from "node:crypto";
import { DEFAULT_COOL, DEFAULT_ORDER_TAGS } from "@bnz-abo/core";
import {
  saveOrderTagSettings,
  createDb,
  eq,
  jobs,
  listVouchers,
  mails,
  runMigrations,
  saveCoolPackages,
  saveCoolSettings,
  saveShopToken,
  withShop,
  type Database,
} from "@bnz-abo/db";
import { derivedKeyring } from "@bnz-abo/db/secret-box";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { AdminClient } from "../shopify/admin-api";
import { runCoolVouchers } from "./cool";
import { COOL_VOUCHER_JOB, runOrderTags } from "./order-tags";

/*
 * Abnahme A8 gegen abo_test mit nachgebildeter Admin-API: Tags je nach Bestellung, Cool-Gutscheine
 * nur nach Zahlung, Rabattcode an den Käufer gebunden und einmal einlösbar, Mail mit allen Codes.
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
const digits = run.replace(/\D/g, "") || "1";
const NOW = new Date("2027-03-01T10:00:00Z");
const COLLECTION = "gid://shopify/Collection/555";
const COOL_VARIANT = "gid://shopify/ProductVariant/900";

let shop = "";
let codes = 0;
const makeCode = (prefix: string) => `${prefix}-${run}-${++codes}`;

interface Call {
  query: string;
  variables: Record<string, unknown>;
}

function order(over: Record<string, unknown> = {}) {
  return {
    id: `gid://shopify/Order/1${digits}${++codes}`,
    name: `#10${codes}`,
    email: "Kunde@Example.com",
    createdAt: "2027-02-28T09:00:00Z",
    cancelledAt: null,
    displayFinancialStatus: "PAID",
    tags: [],
    customer: {
      id: "gid://shopify/Customer/77",
      email: "kunde@example.com",
      numberOfOrders: "1",
      tags: ["prime"],
    },
    lineItems: { nodes: [{ quantity: 2, variant: { id: COOL_VARIANT }, sellingPlan: null }] },
    ...over,
  };
}

function fakeAdmin(o: ReturnType<typeof order>, create?: (call: Call) => unknown) {
  const calls: Call[] = [];
  const admin: AdminClient = {
    async graphql<T>(query: string, variables: Record<string, unknown> = {}) {
      calls.push({ query, variables });
      if (query.includes("AboOrderTags(")) return { order: o } as T;
      if (query.includes("AboOrderTagsAdd")) return { tagsAdd: { userErrors: [] } } as T;
      if (query.includes("AboCoolVoucher("))
        return (create?.({ query, variables }) ?? {
          discountCodeBasicCreate: {
            codeDiscountNode: { id: `gid://shopify/DiscountCodeNode/${calls.length}` },
            userErrors: [],
          },
        }) as T;
      if (query.includes("AboCoolVoucherByCode"))
        return { codeDiscountNodeByCode: { id: "gid://shopify/DiscountCodeNode/1" } } as T;
      throw new Error(`unerwartet: ${query.slice(0, 60)}`);
    },
  } as AdminClient;
  return { admin, calls };
}

beforeAll(async () => {
  await runMigrations(owner);
  shop = await saveShopToken(
    app,
    { domain: `orders-app-${run}.myshopify.com`, accessToken: "t", scopes: "" },
    keyring,
  );
  await withShop(app, shop, async (tx) => {
    await saveCoolPackages(tx, shop, [
      { variantGid: COOL_VARIANT, title: "Cool Box", vouchers: 1 },
    ]);
    await saveCoolSettings(tx, shop, {
      ...DEFAULT_COOL,
      collectionGid: COLLECTION,
      voucherValue: 2499,
    });
  });
});

afterAll(async () => {
  await app.$client.end();
  await owner.$client.end();
});

describe("Bestell-Tags", () => {
  it("aus (Vorgabe nach der Installation): keine Tags, Cool-Gutscheine trotzdem", async () => {
    const o = order();
    const { admin, calls } = fakeAdmin(o);
    const result = await withShop(app, shop, (tx) =>
      runOrderTags(admin, tx, shop, { orderGid: o.id }, makeCode),
    );
    expect(calls.some((c) => c.query.includes("AboOrderTagsAdd"))).toBe(false);
    expect(result).toMatchObject({ added: [], vouchers: 2 });
    // Für die folgenden Fälle einschalten
    await withShop(app, shop, (tx) =>
      saveOrderTagSettings(tx, shop, { ...DEFAULT_ORDER_TAGS, enabled: true }),
    );
  });

  it("setzt Neukunde, Prime und payment-ok und merkt Cool-Gutscheine vor", async () => {
    const o = order();
    const { admin, calls } = fakeAdmin(o);
    const result = await withShop(app, shop, (tx) =>
      runOrderTags(admin, tx, shop, { orderGid: o.id }, makeCode),
    );
    const add = calls.find((c) => c.query.includes("AboOrderTagsAdd"));
    expect(add?.variables.tags).toEqual(["Neukunde", "Prime", "payment-ok"]);
    expect(result).toMatchObject({ vouchers: 2, open: 2 });
    const queued = await withShop(app, shop, (tx) =>
      tx.select().from(jobs).where(eq(jobs.type, COOL_VOUCHER_JOB)),
    );
    expect(queued.some((j) => j.payload.orderGid === o.id)).toBe(true);
  });

  it("unbezahlt: nur Tags ohne payment-ok, keine Gutscheine; vorhandene Tags nicht doppelt", async () => {
    const o = order({
      displayFinancialStatus: "PENDING",
      tags: ["Neukunde"],
      lineItems: {
        nodes: [
          {
            quantity: 1,
            variant: { id: COOL_VARIANT },
            sellingPlan: { sellingPlanId: "gid://shopify/SellingPlan/1" },
          },
        ],
      },
    });
    const { admin, calls } = fakeAdmin(o);
    const result = await withShop(app, shop, (tx) =>
      runOrderTags(admin, tx, shop, { orderGid: o.id }, makeCode),
    );
    const add = calls.find((c) => c.query.includes("AboOrderTagsAdd"));
    expect(add?.variables.tags).toEqual(["Prime", "Abonnent"]);
    expect(result.vouchers).toBeUndefined();
  });

  it("storniert: keine Tags, keine Gutscheine", async () => {
    const o = order({ cancelledAt: "2027-02-28T10:00:00Z" });
    const { admin, calls } = fakeAdmin(o);
    await withShop(app, shop, (tx) => runOrderTags(admin, tx, shop, { orderGid: o.id }, makeCode));
    expect(calls.some((c) => c.query.includes("AboOrderTagsAdd"))).toBe(false);
  });
});

describe("Cool-Gutscheine", () => {
  it("legt je Box einen Code nur für den Käufer an und schickt eine Mail mit allen Codes", async () => {
    const o = order();
    const tags = fakeAdmin(o);
    await withShop(app, shop, (tx) =>
      runOrderTags(tags.admin, tx, shop, { orderGid: o.id }, makeCode),
    );
    const { admin, calls } = fakeAdmin(o);
    const result = await withShop(app, shop, (tx) =>
      runCoolVouchers(admin, tx, shop, { orderGid: o.id }, NOW),
    );
    expect(result).toMatchObject({ open: 2, created: 2, failed: 0, mails: 1 });
    const input = calls[0]!.variables.input as Record<string, unknown>;
    expect(input).toMatchObject({
      context: { customers: { add: ["gid://shopify/Customer/77"] } },
      customerGets: {
        value: { discountAmount: { amount: "24.99", appliesOnEachItem: false } },
        items: { collections: { add: [COLLECTION] } },
      },
      usageLimit: 1,
      appliesOncePerCustomer: true,
      endsAt: "2030-02-28T22:59:59.000Z",
    });
    const mail = await withShop(app, shop, (tx) =>
      tx
        .select()
        .from(mails)
        .where(eq(mails.key, `cool:${o.id}`)),
    );
    expect(mail).toHaveLength(1);
    expect((mail[0]!.data as { codes: string[] }).codes).toHaveLength(2);
    // Zweiter Lauf: nichts mehr offen, keine zweite Mail
    const again = await withShop(app, shop, (tx) =>
      runCoolVouchers(admin, tx, shop, { orderGid: o.id }, NOW),
    );
    expect(again).toMatchObject({ open: 0, created: 0, mails: 0 });
  });

  it("Code schon in Shopify: vorhandenen übernehmen; andere Fehler: failed", async () => {
    const o = order();
    await withShop(app, shop, (tx) =>
      runOrderTags(fakeAdmin(o).admin, tx, shop, { orderGid: o.id }, makeCode),
    );
    let i = 0;
    const { admin } = fakeAdmin(o, () => ({
      discountCodeBasicCreate: {
        codeDiscountNode: null,
        userErrors: [
          i++ === 0
            ? { field: ["code"], code: "TAKEN", message: "Code has already been taken" }
            : { field: ["title"], code: "INVALID", message: "Ungültig" },
        ],
      },
    }));
    const result = await withShop(app, shop, (tx) =>
      runCoolVouchers(admin, tx, shop, { orderGid: o.id }, NOW),
    );
    expect(result).toMatchObject({ created: 1, failed: 1, mails: 0 });
    const failed = await withShop(app, shop, (tx) => listVouchers(tx, { status: "failed" }));
    expect(failed.some((v) => v.orderGid === o.id && v.error === "Ungültig")).toBe(true);
  });
});
