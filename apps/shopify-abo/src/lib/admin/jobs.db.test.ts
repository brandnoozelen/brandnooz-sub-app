import { randomUUID } from "node:crypto";
import type { PlanTerms } from "@bnz-abo/core";
import {
  CONTRACT_STATUS_JOB,
  billingCycles,
  createContract,
  createDb,
  eq,
  getContract,
  getContractDetail,
  jobs,
  requestRefund,
  runMigrations,
  saveShopToken,
  withShop,
  type Database,
  type NewContract,
} from "@bnz-abo/db";
import { derivedKeyring } from "@bnz-abo/db/secret-box";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ProviderError, type Provider } from "../billing/providers/types";
import { PORTAL_SYNC_JOB } from "../portal/shopify-sync";
import { ADMIN_BULK_JOB, REFUND_JOB, bulkPayload, runBulk, runRefund } from "./jobs";

/*
 * Abnahme A7 (Jobs aus dem Admin) gegen abo_test: Massenaktion je Abo im Savepoint mit
 * Shopify-Folgejobs, Erstattung bei Weg B mit nachgebildetem Anbieter.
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
const NOW = new Date("2027-05-02T10:00:00Z");
const NEXT = new Date("2027-05-21T04:00:00Z");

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
let n = 0;
async function contract(over: Partial<NewContract> = {}) {
  const c: NewContract = {
    email: `jobs${++n}-${run}@example.com`,
    shopifyContractGid: `gid://shopify/SubscriptionContract/7${n}${run.replace(/\D/g, "")}`,
    planId: null,
    terms,
    billingProvider: "shopify",
    billingFrom: "2027-01-01",
    startedAt: new Date("2027-02-17T10:00:00Z"),
    nextBillingAt: NEXT,
    deliveries: 3,
    lines: [{ variantGid: "v", title: "Box", quantity: 1, basePrice: 1999 }],
    actor: "system",
    ...over,
  };
  return (await withShop(app, shop, (tx) => createContract(tx, shop, c, keyring))).id;
}

const jobsOf = (type: string) =>
  withShop(app, shop, (tx) => tx.select().from(jobs).where(eq(jobs.type, type)));

function fakeProvider(refund: Provider["refund"]): Provider {
  const unused = () => {
    throw new Error("nicht erwartet");
  };
  return {
    charge: unused,
    parseWebhook: unused,
    resolve: unused,
    refund,
    testConnection: unused,
  } as unknown as Provider;
}

beforeAll(async () => {
  await runMigrations(owner);
  shop = await saveShopToken(
    app,
    { domain: `admin-jobs-${run}.myshopify.com`, accessToken: "t", scopes: "" },
    keyring,
  );
});

afterAll(async () => {
  await app.$client.end();
  await owner.$client.end();
});

describe("Massenaktion", () => {
  it("ändert jedes Abo für sich, sammelt Ablehnungen und reiht Shopify-Jobs ein", async () => {
    const a = await contract();
    const b = await contract({ status: "paused" });
    const payload = bulkPayload.parse({
      ids: [a, b],
      bulk: { action: "shift", days: "7" },
      staffId: "7",
    });
    expect(ADMIN_BULK_JOB).toBe("admin_bulk");
    const result = await withShop(app, shop, (tx) => runBulk(tx, shop, payload, NOW));
    expect(result.done).toBe(1);
    expect(result.skipped).toEqual([{ id: b, reason: "Dieses Abo hat keine weitere Abbuchung." }]);
    expect((await withShop(app, shop, (tx) => getContract(tx, a)))?.nextBillingAt).toEqual(
      new Date("2027-05-28T04:00:00Z"),
    );
    const sync = await jobsOf(PORTAL_SYNC_JOB);
    expect(sync.map((j) => j.payload)).toContainEqual({ contractId: a, action: "next_billing" });
  });

  it("Pausieren und Fortsetzen ändern den Status in Shopify", async () => {
    const a = await contract();
    await withShop(app, shop, (tx) =>
      runBulk(tx, shop, { ids: [a], bulk: { action: "pause" }, staffId: null }, NOW),
    );
    await withShop(app, shop, (tx) =>
      runBulk(
        tx,
        shop,
        { ids: [a], bulk: { action: "resume", day: "2027-06-21" }, staffId: null },
        NOW,
      ),
    );
    const status = (await jobsOf(CONTRACT_STATUS_JOB))
      .map((j) => j.payload as { contractId: string; action: string })
      .filter((p) => p.contractId === a)
      .map((p) => p.action);
    expect(status).toEqual(["pause", "activate"]);
  });

  it("lehnt unsinnige Eingaben ab", () => {
    expect(
      bulkPayload.safeParse({ ids: [], bulk: { action: "pause" }, staffId: null }).success,
    ).toBe(false);
    const zero = bulkPayload.safeParse({
      ids: [randomUUID()],
      bulk: { action: "shift", days: 0 },
      staffId: null,
    });
    expect(zero.success ? null : zero.error.issues[0]?.message).toBe("0 Tage ändert nichts.");
  });
});

describe("Erstattung (Weg B)", () => {
  async function paidAdyen() {
    const id = await contract({
      billingProvider: "adyen",
      paymentRef: { provider: "adyen", shopperReference: "s", storedPaymentMethodId: "p" },
    });
    await withShop(app, shop, (tx) =>
      tx.insert(billingCycles).values({
        shopId: shop,
        contractId: id,
        cycle: 3,
        dueAt: new Date("2027-04-21T04:00:00Z"),
        amount: 1999,
        status: "paid",
        providerPaymentId: "PSP-3",
      }),
    );
    return id;
  }

  it("erstattet mit der Kennung als Idempotenz-Schlüssel", async () => {
    const id = await paidAdyen();
    const refund = await withShop(app, shop, (tx) =>
      requestRefund(
        tx,
        shop,
        { contractId: id, cycle: 3, amount: 999, reason: "" },
        { staffId: null },
        NOW,
      ),
    );
    const calls: unknown[] = [];
    const provider = fakeProvider(async (input) => {
      calls.push(input);
      return { refundId: "RF-1" };
    });
    const result = await withShop(app, shop, (tx) =>
      runRefund(tx, { attempts: 1, payload: { refundId: refund.id } }, async () => provider),
    );
    expect(REFUND_JOB).toBe("admin_refund");
    expect(result).toEqual({ refunded: 999, providerRefundId: "RF-1" });
    expect(calls).toEqual([
      { paymentId: "PSP-3", amount: 999, currency: "EUR", key: `refund:${refund.id}` },
    ]);
    // Zweiter Lauf (z. B. nach Neustart) erstattet nicht noch einmal
    await withShop(app, shop, (tx) =>
      runRefund(tx, { attempts: 2, payload: { refundId: refund.id } }, async () => provider),
    );
    expect(calls).toHaveLength(1);
  });

  it("Netzwerkfehler: Job wiederholen; Ablehnung: gescheitert", async () => {
    const id = await paidAdyen();
    const refund = await withShop(app, shop, (tx) =>
      requestRefund(
        tx,
        shop,
        { contractId: id, cycle: 3, amount: 500, reason: "" },
        { staffId: null },
        NOW,
      ),
    );
    const down = fakeProvider(async () => {
      throw new ProviderError("Adyen 503", 503);
    });
    await expect(
      withShop(app, shop, (tx) =>
        runRefund(tx, { attempts: 1, payload: { refundId: refund.id } }, async () => down),
      ),
    ).rejects.toThrow("503");
    const declined = fakeProvider(async () => {
      throw new ProviderError("Adyen 422: bereits erstattet", 422);
    });
    const result = await withShop(app, shop, (tx) =>
      runRefund(tx, { attempts: 2, payload: { refundId: refund.id } }, async () => declined),
    );
    expect(result).toEqual({ failed: "Adyen 422: bereits erstattet" });
    const detail = await withShop(app, shop, (tx) => getContractDetail(tx, id));
    expect(detail?.refunds[0]).toMatchObject({ status: "failed" });
    expect(detail?.events.some((e) => e.type === "refund_failed")).toBe(true);
  });
});
