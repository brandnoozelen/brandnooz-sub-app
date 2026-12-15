import { randomUUID } from "node:crypto";
import { reconcile, type PlanTerms } from "@bnz-abo/core";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, withShop, type Database } from "./client.js";
import { runMigrations } from "./migrations.js";
import { createContract, type NewContract } from "./queries/contracts.js";
import {
  dryRunCharges,
  getReconcileRun,
  listReconcileRuns,
  reconcileSnapshot,
  saveReconcileRun,
} from "./queries/reconcile.js";
import { saveShopToken } from "./queries/shops.js";
import { billingCycles, mails, shopSettings } from "./schema/index.js";
import { derivedKeyring } from "./secret-box.js";

/* Täglicher Abgleich und Trockenlauf (A10) gegen abo_test, als App-Rolle. */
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

const at = (iso: string) => new Date(iso);
const NOW = at("2027-01-23T07:00:00Z");
let counter = 0;
const contract = (over: Partial<NewContract> = {}): NewContract => ({
  email: `abgleich${++counter}@example.com`,
  planId: null,
  terms,
  billingProvider: "shopify",
  billingFrom: "2027-01-01",
  startedAt: at("2026-10-21T05:00:00Z"),
  nextBillingAt: at("2027-02-21T05:00:00Z"),
  deliveries: 3,
  lines: [
    { variantGid: "gid://shopify/ProductVariant/1", title: "Box", quantity: 1, basePrice: 1990 },
  ],
  actor: "system",
  ...over,
});

let shop = "";
let other = "";

beforeAll(async () => {
  await runMigrations(owner);
  shop = await saveShopToken(
    app,
    { domain: `abgleich-${run}.myshopify.com`, accessToken: "t", scopes: "" },
    keyring,
  );
  other = await saveShopToken(
    app,
    { domain: `abgleich-anders-${run}.myshopify.com`, accessToken: "t", scopes: "" },
    keyring,
  );
});

afterAll(async () => {
  await app.$client.end();
  await owner.$client.end();
});

describe("Abgleich", () => {
  it("lädt den Stand, speichert den Lauf und schreibt einmal am Tag an alertEmail", async () => {
    await withShop(app, shop, async (tx) => {
      await tx
        .insert(shopSettings)
        .values({ shopId: shop, alertEmail: "abo@brandnooz.de" })
        .onConflictDoUpdate({
          target: shopSettings.shopId,
          set: { alertEmail: "abo@brandnooz.de" },
        });
      const ok = await createContract(tx, shop, contract(), keyring);
      // Vor dem Stichtag abgebucht: Regel 2 verletzt
      const early = await createContract(
        tx,
        shop,
        contract({ billingFrom: "2027-02-21" }),
        keyring,
      );
      await tx.insert(billingCycles).values([
        {
          shopId: shop,
          contractId: ok.id,
          cycle: 4,
          status: "paid",
          dueAt: at("2027-01-21T05:00:00Z"),
          amount: 1990,
          paidAt: at("2027-01-21T05:10:00Z"),
        },
        {
          shopId: shop,
          contractId: early.id,
          cycle: 4,
          status: "paid",
          dueAt: at("2027-01-21T05:00:00Z"),
          amount: 1990,
          paidAt: at("2027-01-21T05:10:00Z"),
        },
        // Alt (vor dem Rückblick) und abgeschlossen: wird nicht geladen
        {
          shopId: shop,
          contractId: ok.id,
          cycle: 2,
          status: "paid",
          dueAt: at("2026-11-21T05:00:00Z"),
          amount: 1990,
        },
      ]);
    });

    const snap = await withShop(app, shop, (tx) => reconcileSnapshot(tx, shop, NOW));
    expect(snap.contracts).toHaveLength(2);
    expect(snap.cycles.map((c) => c.cycle)).toEqual([4, 4]);
    expect(snap.alertEmail).toBe("abo@brandnooz.de");
    expect(snap.unpaidAfterDays).toBe(10);

    const findings = reconcile({
      now: NOW,
      contracts: snap.contracts,
      cycles: snap.cycles,
      shopify: null,
      orders: null,
      payments: {},
      paymentsSince: "2027-01-13",
      paymentOkTag: snap.paymentOkTag,
      unpaidAfterDays: snap.unpaidAfterDays,
    });
    expect(findings.map((f) => f.code)).toEqual(["abbuchung_vor_stichtag"]);

    const save = () =>
      withShop(app, shop, (tx) =>
        saveReconcileRun(tx, shop, {
          kind: "daily",
          checked: {
            contracts: 2,
            cycles: 2,
            shopify: null,
            orders: null,
            payments: {},
            notes: [],
          },
          findings,
          alertEmail: snap.alertEmail,
          now: NOW,
        }),
      );
    const first = await save();
    expect(first.mailed).toBe(true);
    const second = await save();
    expect(second.mailed).toBe(false); // gleicher Tag, eine Mail

    await withShop(app, shop, async (tx) => {
      const runs = await listReconcileRuns(tx);
      expect(runs).toHaveLength(2);
      expect(runs[0]).toMatchObject({ total: 1, errors: 1, status: "done" });
      const stored = await getReconcileRun(tx, first.runId);
      expect(stored?.summary).toEqual({ abbuchung_vor_stichtag: 1 });
      expect(stored?.mailedTo).toBe("abo@brandnooz.de");
      const sent = await tx.select().from(mails).where(eq(mails.template, "reconcile_alert"));
      expect(sent).toHaveLength(1);
      expect(sent[0]!.data).toMatchObject({ day: "2027-01-23", total: 1, errors: 1 });
    });

    // RLS: der andere Shop sieht die Läufe nicht
    expect(await withShop(app, other, (tx) => listReconcileRuns(tx))).toEqual([]);
  });

  it("Trockenlauf: umgezogene Abos, die die Altplattform am Tag noch abrechnet", async () => {
    await withShop(app, other, async (tx) => {
      // Termin liegt vor dem Tag: im Takt bis zum 21.02. weiterzählen
      await createContract(
        tx,
        other,
        contract({
          importRef: "rails:100001",
          billingFrom: null,
          nextBillingAt: at("2027-01-21T05:00:00Z"),
        }),
        keyring,
      );
      // Stichtag schon erreicht: rechnet die App selbst
      await createContract(
        tx,
        other,
        contract({ importRef: "rails:100002", billingFrom: "2027-02-21" }),
        keyring,
      );
      // Kein Umzug
      await createContract(tx, other, contract({ billingFrom: null }), keyring);
      // Gekündigt, letzte Lieferung erreicht
      await createContract(
        tx,
        other,
        contract({
          importRef: "rails:100003",
          billingFrom: null,
          status: "cancelled",
          endsAfterDelivery: 3,
        }),
        keyring,
      );
    });
    const charges = await withShop(app, other, (tx) => dryRunCharges(tx, "2027-02-21"));
    expect(charges).toEqual([{ legacyId: "100001", amount: 1990 }]);
  });
});
