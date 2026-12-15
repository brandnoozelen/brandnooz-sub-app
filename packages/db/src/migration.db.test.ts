import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { berlinDay, migrateRows, readLegacyFile } from "@bnz-abo/core";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, withShop, type Database } from "./client.js";
import { runMigrations } from "./migrations.js";
import { readPaymentRef } from "./queries/contracts.js";
import {
  activateBatch,
  deleteMigratedContract,
  finishUndo,
  importMigration,
  listBatches,
  markRefCheck,
  markShopifyCreated,
  MigrationError,
  migrationMappings,
  pendingShopify,
  readMigrationPayload,
  refsToCheck,
  saveEditionMapping,
  saveOfferMapping,
  startUndo,
  undoCandidates,
} from "./queries/migration.js";
import { saveShopToken } from "./queries/shops.js";
import { contractEvents, contracts, mails, migrationContracts, plans } from "./schema/index.js";
import { derivedKeyring } from "./secret-box.js";

/* Umzug (A9) gegen abo_test, als App-Rolle: Zuordnung, Import, Shopify-Stand, Aktivierung, Rückgängig. */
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
const V = "gid://shopify/ProductVariant/";
const template = readFileSync(
  new URL("../../../docs/umzug/abos-vorlage.csv", import.meta.url),
  "utf8",
).replaceAll(/\n(1\d{5}),/g, (_m, id: string) => `\n${id}${run.replace(/\D/g, "").slice(0, 3)},`);

let shop = "";
let planId = "";

async function prepared(paypalRoute: "shopify" | "paypal_direct" = "shopify") {
  const read = readLegacyFile(template);
  if (!read.ok) throw new Error(read.message);
  const maps = await withShop(app, shop, (tx) => migrationMappings(tx));
  return migrateRows(read.rows, { ...maps, today: "2027-01-15", paypalRoute });
}

beforeAll(async () => {
  await runMigrations(owner);
  shop = await saveShopToken(
    app,
    { domain: `migration-${run}.myshopify.com`, accessToken: "t", scopes: "" },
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
        fixed: { days: [21], cutoffDays: 0 },
        shopifyPlanGid: `gid://shopify/SellingPlan/9${run.replace(/\D/g, "")}`,
      })
      .returning({ id: plans.id, gid: plans.shopifyPlanGid });
    planId = plan!.id;
    await saveEditionMapping(tx, shop, [
      { key: "12::mit-alkohol", target: { variantGid: `${V}1`, title: "Box", sku: "BOX" } },
      { key: "12:3:ohne-alkohol", target: { variantGid: `${V}2`, title: "Box Plus", sku: "BP" } },
    ]);
    const saved = await saveOfferMapping(tx, shop, [
      { offerId: "501", planId, sellingPlanGid: null },
      { offerId: "612", planId: null, sellingPlanGid: plan!.gid },
      { offerId: "700", planId: null, sellingPlanGid: "gid://shopify/SellingPlan/1" },
    ]);
    expect(saved).toEqual({ saved: 2, unknown: ["700"] });
  });
});

afterAll(async () => {
  await app.$client.end();
  await owner.$client.end();
});

describe("Import", () => {
  it("legt Abos ohne Stichtag an, verschlüsselt Referenz und Adresse, zweiter Import doppelt nichts", async () => {
    const { items, report } = await prepared();
    expect(report.ok).toBe(3);
    const first = await withShop(app, shop, (tx) =>
      importMigration(
        tx,
        shop,
        {
          cohort: "Test",
          fileName: "abos.csv",
          paypalRoute: "shopify",
          items,
          report,
          staffId: "7",
        },
        keyring,
      ),
    );
    expect(first).toMatchObject({ created: 3, existing: 0 });
    const again = await withShop(app, shop, (tx) =>
      importMigration(
        tx,
        shop,
        {
          cohort: "Test",
          fileName: "abos.csv",
          paypalRoute: "shopify",
          items,
          report,
          staffId: null,
        },
        keyring,
      ),
    );
    expect(again).toEqual({ batchId: null, created: 0, existing: 3 });

    const rows = await withShop(app, shop, (tx) =>
      tx
        .select({ c: contracts, m: migrationContracts })
        .from(migrationContracts)
        .innerJoin(contracts, eq(contracts.id, migrationContracts.contractId))
        .where(eq(migrationContracts.batchId, first.batchId!)),
    );
    expect(rows).toHaveLength(3);
    for (const { c } of rows) expect(c.billingFrom).toBeNull();
    const gc = rows.find((r) => r.c.billingProvider === "gocardless")!;
    expect(readPaymentRef(gc.c, keyring)).toMatchObject({ mandateId: "MD000EXAMPLE1" });
    expect(gc.m.refCheck).toBe("unchecked");
    expect(readMigrationPayload(gc.m, keyring)?.shipping.city).toBe("Berlin");
    const paypal = rows.find((r) => r.c.billingProvider === "shopify")!;
    expect(paypal.c).toMatchObject({
      status: "cancelled",
      cancelReason: "Produkte nicht neu genug",
    });
    expect(paypal.m.refCheck).toBe("not_needed");
    expect(readMigrationPayload(paypal.m, keyring)?.paypalAgreementId).toBe("B-0EXAMPLE00000000");
  });
});

describe("Aktivierung und Rückgängig", () => {
  it("aktiviert erst, wenn alles in Shopify steht und Referenzen geprüft sind; rückt Altplattform-Termine vor", async () => {
    const [batch] = await withShop(app, shop, (tx) => listBatches(tx));
    const batchId = batch!.id;
    expect(batch).toMatchObject({ contracts: 3, shopify: { pending: 3 }, activated: 0 });

    const activate = () =>
      withShop(app, shop, (tx) =>
        activateBatch(tx, shop, { batchId, from: "2027-03-01", staffId: "7", today: "2027-01-15" }),
      );
    await expect(activate()).rejects.toThrow(/noch nicht in Shopify/);

    await withShop(app, shop, async (tx) => {
      for (const { contract } of await pendingShopify(tx, batchId))
        await markShopifyCreated(tx, shop, contract.id, {
          contractGid: `gid://shopify/SubscriptionContract/${contract.number}${run.replace(/\D/g, "")}`,
          customerGid: "gid://shopify/Customer/1",
          paymentMethodGid: null,
        });
    });
    await expect(activate()).rejects.toThrow(/Zahlungsreferenz/);
    await withShop(app, shop, async (tx) => {
      for (const { contract } of await refsToCheck(tx, batchId))
        await markRefCheck(tx, contract.id, true);
    });
    await expect(
      withShop(app, shop, (tx) =>
        activateBatch(tx, shop, {
          batchId,
          from: "2027-01-10",
          staffId: null,
          today: "2027-01-15",
        }),
      ),
    ).rejects.toBeInstanceOf(MigrationError);

    const result = await activate();
    // Stichtag 1.3.: Februar-Termin bucht noch die Altplattform → GoCardless rückt auf den 21.3.
    expect(result).toMatchObject({ activated: 3, advanced: 2, mails: 3 });
    const all = await withShop(app, shop, (tx) =>
      tx
        .select()
        .from(contracts)
        .innerJoin(migrationContracts, eq(migrationContracts.contractId, contracts.id))
        .where(eq(migrationContracts.batchId, batchId)),
    );
    const gc = all.find((r) => r.contracts.billingProvider === "gocardless")!.contracts;
    expect(gc.billingFrom).toBe("2027-03-01");
    expect(berlinDay(gc.nextBillingAt!)).toBe("2027-03-21");
    expect(gc.deliveries).toBe(21);
    for (const r of all) expect(r.migration_contracts.payloadEncrypted).toBeNull();
    const sent = await withShop(app, shop, (tx) =>
      tx.select().from(mails).where(eq(mails.template, "subscription_migrated")),
    );
    expect(sent).toHaveLength(3);
    const events = await withShop(app, shop, (tx) =>
      tx.select().from(contractEvents).where(eq(contractEvents.contractId, gc.id)),
    );
    expect(events.map((e) => e.type)).toEqual(["imported", "imported", "activated"]);

    await expect(withShop(app, shop, (tx) => startUndo(tx, batchId))).rejects.toThrow(/aktiviert/);
  });

  it("nimmt einen nicht aktivierten Lauf zurück", async () => {
    const { items, report } = await prepared("paypal_direct");
    const fresh = items.map((i) => ({ ...i, ref: `${i.ref}-b`, legacyId: `${i.legacyId}9` }));
    const { batchId } = await withShop(app, shop, (tx) =>
      importMigration(
        tx,
        shop,
        {
          cohort: "Zwei",
          fileName: "b.csv",
          paypalRoute: "paypal_direct",
          items: fresh,
          report,
          staffId: null,
        },
        keyring,
      ),
    );
    if (!batchId) throw new Error("Lauf fehlt");
    expect(await withShop(app, shop, (tx) => startUndo(tx, batchId))).toBe(3);
    await withShop(app, shop, async (tx) => {
      for (const c of await undoCandidates(tx, batchId))
        await deleteMigratedContract(tx, c.contractId);
      expect(await finishUndo(tx, batchId)).toBe(true);
    });
    const batches = await withShop(app, shop, (tx) => listBatches(tx));
    expect(batches.find((b) => b.id === batchId)).toMatchObject({ status: "undone", contracts: 0 });
  });
});
