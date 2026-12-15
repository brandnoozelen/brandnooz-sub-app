import { randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, withShop, type Database } from "./client.js";
import { runMigrations } from "./migrations.js";
import { createContract, getContract, type NewContract } from "./queries/contracts.js";
import { enqueueShopJobs } from "./queries/jobs.js";
import {
  CHARGE_JOB,
  CONTRACT_STATUS_JOB,
  completeCycle,
  failCycle,
  idempotencyKey,
  listMails,
  lockCharge,
  mirrorShopifyStatus,
  PROVIDER_ORDER_JOB,
  chargebackCycle,
  findCycleByProviderPayment,
  markOrderSynced,
  noteProviderPayment,
  orderKey,
  parseIdempotencyKey,
  parseOrderKey,
  planRenewals,
  type ChargeRequest,
} from "./queries/renewals.js";
import {
  getProviderAccount,
  listProviderAccounts,
  saveProviderAccount,
} from "./queries/providers.js";
import { saveShopToken } from "./queries/shops.js";
import { billingCycles, contracts, jobs } from "./schema/index.js";
import { derivedKeyring } from "./secret-box.js";
import type { PlanTerms } from "@bnz-abo/core";

/*
 * Planer der Abrechnung (A4) gegen abo_test, als App-Rolle wie im Betrieb. Die Uhr ist ein
 * Parameter: Abschluss 17.02.2027, Abbuchung am 21.03.2027 um 06:00 Berliner Zeit.
 */
const OWNER_URL =
  process.env.TEST_MIGRATION_DATABASE_URL ??
  "postgres://abo_owner:abo_owner@localhost:5432/abo_test";
const APP_URL =
  process.env.TEST_DATABASE_URL ?? "postgres://abo_app:abo_app@localhost:5432/abo_test";

const owner = createDb(OWNER_URL, { max: 1 });
const app: Database = createDb(APP_URL, { max: 8 });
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
const DUE = at("2027-03-21T05:00:00Z");
const REMIND = at("2027-03-14T06:00:00Z");
const CHARGE = at("2027-03-21T05:10:00Z");

let counter = 0;
const contract = (over: Partial<NewContract> = {}): NewContract => ({
  email: `kunde${++counter}@example.com`,
  shopifyContractGid: `gid://shopify/SubscriptionContract/${run}${counter}`,
  planId: null,
  terms,
  billingProvider: "shopify",
  billingFrom: "2027-02-17",
  startedAt: at("2027-02-17T10:00:00Z"),
  nextBillingAt: DUE,
  deliveries: 1,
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

async function newShop(name: string): Promise<string> {
  return saveShopToken(
    app,
    { domain: `${name}-${run}.myshopify.com`, accessToken: "t", scopes: "" },
    keyring,
  );
}

const add = (shopId: string, over: Partial<NewContract> = {}) =>
  withShop(app, shopId, (tx) => createContract(tx, shopId, contract(over), keyring)).then(
    (r) => r.id,
  );

const plan = (shopId: string, now: Date) =>
  withShop(app, shopId, (tx) => planRenewals(tx, shopId, now));

const cycles = (shopId: string, contractId: string) =>
  withShop(app, shopId, (tx) =>
    tx
      .select()
      .from(billingCycles)
      .where(eq(billingCycles.contractId, contractId))
      .orderBy(billingCycles.cycle),
  );

const jobsFor = (shopId: string, type: string, contractId: string) =>
  withShop(app, shopId, (tx) =>
    tx
      .select()
      .from(jobs)
      .where(and(eq(jobs.type, type), sql`${jobs.payload}->>'contractId' = ${contractId}`)),
  );

const complete = (shopId: string, r: ChargeRequest, now: Date) =>
  withShop(app, shopId, (tx) =>
    completeCycle(
      tx,
      shopId,
      {
        contractId: r.contractId,
        cycle: r.cycle,
        orderGid: "gid://shopify/Order/1",
        attemptGid: null,
      },
      now,
    ),
  );

const fail = (shopId: string, r: ChargeRequest, now: Date) =>
  withShop(app, shopId, (tx) =>
    failCycle(tx, shopId, { ...r, reason: "Karte abgelehnt", code: "CARD_DECLINED" }, now),
  );

beforeAll(async () => {
  await runMigrations(owner);
});

afterAll(async () => {
  await owner.$client.end();
  await app.$client.end();
});

describe("Idempotenz-Schlüssel", () => {
  it("hin und zurück; fremde Schlüssel werden nicht erkannt", () => {
    const r = { contractId: randomUUID(), cycle: 4, attempt: 2 };
    expect(parseIdempotencyKey(idempotencyKey(r))).toEqual(r);
    expect(parseIdempotencyKey("seal-123")).toBeNull();
  });
});

describe("Planer", () => {
  let shop = "";
  beforeAll(async () => {
    shop = await newShop("plan");
  });

  it("legt den Zyklus im Vorlauf an, mit Betrag und Erinnerung – genau einmal", async () => {
    const id = await add(shop);
    expect((await plan(shop, at("2027-03-01T06:00:00Z"))).created).toBe(0);
    const r = await plan(shop, REMIND);
    expect(r.created).toBeGreaterThanOrEqual(1);
    const [c] = await cycles(shop, id);
    expect(c).toMatchObject({ cycle: 2, status: "scheduled", amount: 1999, dueAt: DUE });
    expect(c!.remindedAt).not.toBeNull();
    await plan(shop, REMIND);
    expect(await cycles(shop, id)).toHaveLength(1);
    const sent = await withShop(app, shop, (tx) => listMails(tx, id));
    expect(sent.map((m) => m.key)).toEqual(["reminder:2"]);
  });

  it("Regel 2: ohne Stichtag oder vor dem Stichtag kein Zyklus", async () => {
    const none = await add(shop, { billingFrom: null });
    const later = await add(shop, { billingFrom: "2027-04-21" });
    await plan(shop, REMIND);
    await plan(shop, CHARGE);
    expect(await cycles(shop, none)).toHaveLength(0);
    expect(await cycles(shop, later)).toHaveLength(0);
    expect(await jobsFor(shop, CHARGE_JOB, later)).toHaveLength(0);
  });

  it("Weg B: GoCardless mit SEPA-Vorlauf (6 Tage), Adyen am Termin", async () => {
    // Ohne Zahlungsreferenz darf Weg B keinen Stichtag haben (Datenbank) – mit Referenz:
    const sepa = await add(shop, {
      billingProvider: "gocardless",
      paymentRef: { provider: "gocardless", customerId: "CU1", mandateId: "MD1" },
    });
    const card = await add(shop, {
      billingProvider: "adyen",
      paymentRef: { provider: "adyen", shopperReference: "S1", storedPaymentMethodId: "P1" },
    });
    await plan(shop, at("2027-03-14T06:00:00Z"));
    expect(await jobsFor(shop, CHARGE_JOB, sepa)).toHaveLength(0);
    await plan(shop, at("2027-03-15T05:10:00Z"));
    expect(await jobsFor(shop, CHARGE_JOB, sepa)).toHaveLength(1);
    expect(await jobsFor(shop, CHARGE_JOB, card)).toHaveLength(0);
    await plan(shop, CHARGE);
    expect(await jobsFor(shop, CHARGE_JOB, card)).toHaveLength(1);
    expect(await jobsFor(shop, CHARGE_JOB, sepa)).toHaveLength(1);
  });

  it("fällig: Abbuchung genau einmal eingereiht, auch bei zwei Planern gleichzeitig", async () => {
    const id = await add(shop);
    await Promise.all([plan(shop, CHARGE), plan(shop, CHARGE)]);
    await plan(shop, CHARGE);
    const [c] = await cycles(shop, id);
    expect(c!.status).toBe("charging");
    const queued = await jobsFor(shop, CHARGE_JOB, id);
    expect(queued).toHaveLength(1);
    expect(queued[0]!.payload).toEqual({ contractId: id, cycle: 2, attempt: 1 });
  });

  it("Stichtag zurückgenommen, bevor abgebucht wurde: Zyklus fällt aus", async () => {
    const id = await add(shop);
    await plan(shop, REMIND);
    await withShop(app, shop, (tx) =>
      tx.update(contracts).set({ billingFrom: null }).where(eq(contracts.id, id)),
    );
    await plan(shop, CHARGE);
    const [c] = await cycles(shop, id);
    expect(c).toMatchObject({ status: "skipped" });
    expect(await jobsFor(shop, CHARGE_JOB, id)).toHaveLength(0);
  });

  it("Erfolg: Lieferung zählt, nächster 21.; ein zweites Ergebnis ändert nichts", async () => {
    const id = await add(shop);
    await plan(shop, CHARGE);
    const r = { contractId: id, cycle: 2, attempt: 1 };
    const ctx = await withShop(app, shop, (tx) => lockCharge(tx, r));
    expect(ctx?.lines).toHaveLength(1);
    const done = await complete(shop, r, at("2027-03-21T05:15:00Z"));
    expect(done).toMatchObject({ status: "paid", ended: false });
    if (done?.status !== "paid") throw new Error();
    expect(done.nextBillingAt?.toISOString()).toBe("2027-04-21T04:00:00.000Z");
    expect((await complete(shop, r, at("2027-03-21T06:00:00Z")))?.status).toBe("already");
    expect(await failCycle_(shop, r)).toBeNull();
    const c = await withShop(app, shop, (tx) => getContract(tx, id));
    expect(c).toMatchObject({ deliveries: 2 });
    // Veralteter Auftrag (schon bezahlt) wird nicht noch einmal abgebucht
    expect(await withShop(app, shop, (tx) => lockCharge(tx, r))).toBeNull();
  });

  it("Fehlschlag: +3 und +7 Tage, dann pausiert; Ergebnis je Versuch nur einmal", async () => {
    const id = await add(shop);
    await plan(shop, CHARGE);
    const first = await fail(
      shop,
      { contractId: id, cycle: 2, attempt: 1 },
      at("2027-03-21T05:20:00Z"),
    );
    expect(first).toMatchObject({ status: "retry", firstFailure: true });
    if (first?.status !== "retry") throw new Error();
    expect(first.retryAt.toISOString()).toBe("2027-03-24T05:00:00.000Z");
    expect(await fail(shop, { contractId: id, cycle: 2, attempt: 1 }, CHARGE)).toBeNull();

    // Vor dem Termin der Wiederholung passiert nichts
    await plan(shop, at("2027-03-23T05:00:00Z"));
    expect(await jobsFor(shop, CHARGE_JOB, id)).toHaveLength(1);
    await plan(shop, at("2027-03-24T05:00:00Z"));
    const queued = await jobsFor(shop, CHARGE_JOB, id);
    expect(queued.map((j) => j.payload.attempt).sort()).toEqual([1, 2]);

    expect(
      (await fail(shop, { contractId: id, cycle: 2, attempt: 2 }, at("2027-03-24T05:05:00Z")))
        ?.status,
    ).toBe("retry");
    await plan(shop, at("2027-03-28T05:00:00Z"));
    const final = await fail(
      shop,
      { contractId: id, cycle: 2, attempt: 3 },
      at("2027-03-28T05:05:00Z"),
    );
    expect(final).toMatchObject({ status: "failed", then: "pause", firstFailure: false });
    const c = await withShop(app, shop, (tx) => getContract(tx, id));
    expect(c?.status).toBe("paused");
    expect((await jobsFor(shop, CONTRACT_STATUS_JOB, id)).map((j) => j.payload.action)).toEqual([
      "pause",
    ]);
    const sent = await withShop(app, shop, (tx) => listMails(tx, id));
    expect(sent.filter((m) => m.template === "subscription_payment_failed")).toHaveLength(3);

    // Pausiert: der Planer legt nichts Neues an
    await plan(shop, at("2027-04-14T06:00:00Z"));
    expect(await cycles(shop, id)).toHaveLength(1);

    // Späte Zahlung (z. B. Nachfrage nach dem letzten Versuch) zählt und setzt das Abo fort
    const late = await complete(
      shop,
      { contractId: id, cycle: 2, attempt: 3 },
      at("2027-03-29T10:00:00Z"),
    );
    expect(late).toMatchObject({ status: "paid" });
    expect((await withShop(app, shop, (tx) => getContract(tx, id)))?.status).toBe("active");
  });

  it("Abbuchung ohne Ergebnis wird nach zwei Stunden erneut nachgefragt (gleicher Versuch)", async () => {
    const id = await add(shop);
    await plan(shop, CHARGE);
    // Job ist weg (z. B. endgültig gescheitert)
    await withShop(app, shop, (tx) =>
      tx
        .update(jobs)
        .set({ status: "failed" })
        .where(sql`${jobs.payload}->>'contractId' = ${id}`),
    );
    expect(
      (await plan(shop, at("2027-03-21T06:00:00Z"))).stale.map((s) => s.contractId),
    ).not.toContain(id);
    const r = await plan(shop, at("2027-03-21T07:30:00Z"));
    expect(r.stale).toContainEqual({ contractId: id, cycle: 2, attempt: 1 });
  });

  it("Prepaid für sich selbst: nach dem Block je Lieferung, mit Hinweis", async () => {
    const id = await add(shop, {
      terms: { ...terms, prepaid: { deliveries: 3, after: "continue" } },
      prepaidThrough: 3,
      nextBillingAt: DUE,
    });
    await plan(shop, REMIND);
    const [c] = await cycles(shop, id);
    expect(c).toMatchObject({ cycle: 4, amount: 1999 });
    const sent = await withShop(app, shop, (tx) => listMails(tx, id));
    expect(sent.map((m) => m.key).sort()).toEqual(["prepaid_ending:4", "reminder:4"]);
  });

  it("gekündigt und letzte Lieferung erreicht: Abo endet, Vertrag in Shopify wird gekündigt", async () => {
    const id = await add(shop, { status: "cancelled", endsAfterDelivery: 1 });
    const r = await plan(shop, REMIND);
    expect(r.ended).toBeGreaterThanOrEqual(1);
    expect(await cycles(shop, id)).toHaveLength(0);
    const c = await withShop(app, shop, (tx) => getContract(tx, id));
    expect(c).toMatchObject({ status: "ended", nextBillingAt: null });
    expect((await jobsFor(shop, CONTRACT_STATUS_JOB, id)).map((j) => j.payload.action)).toEqual([
      "cancel",
    ]);
  });

  it("Status aus Shopify: gekündigt → beendet, offener Zyklus fällt aus; eigene Änderung ändert nichts", async () => {
    const id = await add(shop);
    await plan(shop, REMIND);
    const gid = (await withShop(app, shop, (tx) => getContract(tx, id)))!.shopifyContractGid!;
    const m = (status: string) =>
      withShop(app, shop, (tx) =>
        mirrorShopifyStatus(tx, shop, { contractGid: gid, status, nextBillingDate: null }),
      );
    expect(await m("ACTIVE")).toBeNull();
    expect(await m("CANCELLED")).toBe("ended");
    expect(await m("CANCELLED")).toBeNull();
    const [c] = await cycles(shop, id);
    expect(c!.status).toBe("skipped");
  });
});

describe("Fortsetzung nach dem letzten Fehlversuch", () => {
  it("in Shopify fortgesetzt: Termin in der Zukunft, Zyklus wieder offen, neuer Versuch", async () => {
    const shop = await newShop("resume");
    const id = await add(shop);
    await plan(shop, CHARGE);
    for (const [attempt, day] of [
      [1, "2027-03-21"],
      [2, "2027-03-24"],
      [3, "2027-03-28"],
    ] as const) {
      await plan(shop, at(`${day}T05:00:00Z`));
      await fail(shop, { contractId: id, cycle: 2, attempt }, at(`${day}T05:05:00Z`));
    }
    const gid = (await withShop(app, shop, (tx) => getContract(tx, id)))!.shopifyContractGid!;
    // Händler setzt das Abo am 02.04. in Shopify fort; Shopify nennt keinen Termin
    expect(
      await withShop(app, shop, (tx) =>
        mirrorShopifyStatus(
          tx,
          shop,
          { contractGid: gid, status: "ACTIVE", nextBillingDate: null },
          at("2027-04-02T10:00:00Z"),
        ),
      ),
    ).toBe("active");
    const c = await withShop(app, shop, (tx) => getContract(tx, id));
    expect(c?.nextBillingAt?.toISOString()).toBe("2027-04-21T04:00:00.000Z");

    await plan(shop, at("2027-04-14T06:00:00Z"));
    const [cycle] = await cycles(shop, id);
    expect(cycle).toMatchObject({ cycle: 2, status: "scheduled", attempts: 3 });
    const r = await plan(shop, at("2027-04-21T04:05:00Z"));
    expect(r.charges).toContainEqual({ contractId: id, cycle: 2, attempt: 4 });
    const keys = (await jobsFor(shop, CHARGE_JOB, id)).map((j) =>
      idempotencyKey(j.payload as unknown as ChargeRequest),
    );
    expect(new Set(keys).size).toBe(4);
  });
});

// Kleiner Umweg, damit der Test oben lesbar bleibt
const failCycle_ = (shopId: string, r: ChargeRequest) =>
  fail(shopId, r, at("2027-03-21T06:00:00Z"));

describe("Abnahme A4: ein Monat mit 1.000 Abos ohne Doppelbuchung", () => {
  const N = 1000;
  let shop = "";
  let ids: string[] = [];

  beforeAll(async () => {
    shop = await newShop("sim");
    ids = await withShop(app, shop, async (tx) => {
      const out: string[] = [];
      for (let i = 0; i < N; i++)
        out.push((await createContract(tx, shop, contract(), keyring)).id);
      return out;
    });
  }, 120_000);

  const charges = () =>
    withShop(app, shop, (tx) =>
      tx.select({ payload: jobs.payload }).from(jobs).where(eq(jobs.type, CHARGE_JOB)),
    ).then((rows) => rows.map((r) => r.payload as unknown as ChargeRequest));

  it("Vorlauf, Abbuchung, Wiederholungen, nächster Monat", async () => {
    // 14.03.: zwei Planer gleichzeitig legen zusammen genau 1.000 Zyklen an
    const [a, b] = await Promise.all([plan(shop, REMIND), plan(shop, REMIND)]);
    expect(a.created + b.created).toBe(N);
    expect(a.reminders + b.reminders).toBe(N);

    // 21.03.: zwei Planer gleichzeitig reihen genau 1.000 Abbuchungen ein
    const [c, d] = await Promise.all([plan(shop, CHARGE), plan(shop, CHARGE)]);
    expect(c.charges.length + d.charges.length).toBe(N);
    expect(await charges()).toHaveLength(N);

    // Ergebnisse: jede 10. abgelehnt; jeder Erfolg kommt doppelt (Webhook und Nachfrage)
    const index = new Map(ids.map((id, i) => [id, i]));
    for (const r of await charges()) {
      if (index.get(r.contractId)! % 10 === 0) await fail(shop, r, at("2027-03-21T05:30:00Z"));
      else {
        await complete(shop, r, at("2027-03-21T05:30:00Z"));
        expect((await complete(shop, r, at("2027-03-21T05:31:00Z")))?.status).toBe("already");
      }
    }

    // 24.03.: 100 Wiederholungen; jede 20. scheitert erneut
    const retry1 = await plan(shop, at("2027-03-24T05:00:00Z"));
    expect(retry1.charges).toHaveLength(N / 10);
    for (const r of retry1.charges) {
      expect(r.attempt).toBe(2);
      if (index.get(r.contractId)! % 20 === 0) await fail(shop, r, at("2027-03-24T05:30:00Z"));
      else await complete(shop, r, at("2027-03-24T05:30:00Z"));
    }

    // 28.03.: 50 letzte Versuche scheitern → pausiert
    const retry2 = await plan(shop, at("2027-03-28T05:00:00Z"));
    expect(retry2.charges).toHaveLength(N / 20);
    for (const r of retry2.charges) await fail(shop, r, at("2027-03-28T05:30:00Z"));

    const all = await charges();
    expect(new Set(all.map(idempotencyKey)).size).toBe(all.length);
    expect(all).toHaveLength(N + N / 10 + N / 20);

    const summary = await withShop(app, shop, (tx) =>
      tx.execute<{ status: string; n: number }>(sql`
        select status::text, count(*)::int as n from billing_cycles group by status order by status`),
    );
    expect(Object.fromEntries(summary.map((r) => [r.status, r.n]))).toEqual({
      failed: N / 20,
      paid: N - N / 20,
    });
    const states = await withShop(app, shop, (tx) =>
      tx.execute<{ status: string; deliveries: number; n: number }>(sql`
        select status::text, deliveries, count(*)::int as n from contracts group by 1, 2 order by 1`),
    );
    expect(states.map((r) => ({ ...r }))).toEqual([
      { status: "active", deliveries: 2, n: N - N / 20 },
      { status: "paused", deliveries: 1, n: N / 20 },
    ]);

    // 14.04.: nächster Monat nur für die aktiven Abos, Lieferung 3
    const april = await plan(shop, at("2027-04-14T06:00:00Z"));
    expect(april.created).toBe(N - N / 20);
    const next = await withShop(app, shop, (tx) =>
      tx.execute<{ n: number }>(sql`
        select count(*)::int as n from billing_cycles
        where cycle = 3 and due_at = '2027-04-21T04:00:00Z'::timestamptz`),
    );
    expect(next[0]!.n).toBe(N - N / 20);
  }, 300_000);
});

describe("Weg B (A5)", () => {
  let shop = "";
  beforeAll(async () => {
    shop = await newShop("wegb");
  });
  const sepa = () =>
    add(shop, {
      billingProvider: "gocardless",
      paymentRef: { provider: "gocardless", customerId: "CU1", mandateId: "MD1" },
    });

  it("Schlüssel der Bestellung: einer je Zyklus, nicht mit dem Versuch zu verwechseln", () => {
    const r = { contractId: randomUUID(), cycle: 4 };
    expect(parseOrderKey(orderKey(r))).toEqual(r);
    expect(parseIdempotencyKey(orderKey(r))).toBeNull();
    expect(parseOrderKey(idempotencyKey({ ...r, attempt: 1 }))).toBeNull();
  });

  it("bezahlt: Bestellung fehlt → Planer reiht sie nach zwei Stunden erneut ein, bis sie da ist", async () => {
    const id = await sepa();
    await plan(shop, at("2027-03-15T05:10:00Z"));
    const r = { contractId: id, cycle: 2, attempt: 1 };
    await withShop(app, shop, (tx) => noteProviderPayment(tx, r, `PM${run}1`));
    expect(await withShop(app, shop, (tx) => findCycleByProviderPayment(tx, `PM${run}1`))).toEqual({
      contractId: id,
      cycle: 2,
    });
    await withShop(app, shop, (tx) =>
      completeCycle(
        tx,
        shop,
        { contractId: id, cycle: 2, orderGid: null, attemptGid: null },
        CHARGE,
      ),
    );
    const later = at("2027-03-25T08:00:00Z");
    expect((await plan(shop, later)).orders).toBeGreaterThanOrEqual(1);
    expect(await jobsFor(shop, PROVIDER_ORDER_JOB, id)).toHaveLength(1);
    // Job wartet noch: nicht doppelt
    await plan(shop, at("2027-03-26T08:00:00Z"));
    expect(await jobsFor(shop, PROVIDER_ORDER_JOB, id)).toHaveLength(1);
    await withShop(app, shop, (tx) =>
      markOrderSynced(tx, shop, { contractId: id, cycle: 2 }, "gid://shopify/Order/77", later),
    );
    await withShop(app, shop, (tx) =>
      tx
        .update(jobs)
        .set({ status: "done" })
        .where(sql`${jobs.payload}->>'contractId' = ${id}`),
    );
    await plan(shop, at("2027-03-27T08:00:00Z"));
    expect(await jobsFor(shop, PROVIDER_ORDER_JOB, id)).toHaveLength(1);
    const [c] = await cycles(shop, id);
    expect(c).toMatchObject({ shopifyOrderGid: "gid://shopify/Order/77" });
    expect(c!.orderSyncedAt).not.toBeNull();
  });

  it("SEPA-Abbuchung ohne Ergebnis: erst nach 24 Stunden erneut nachgefragt", async () => {
    const id = await sepa();
    await plan(shop, at("2027-03-15T05:10:00Z"));
    await withShop(app, shop, (tx) =>
      tx
        .update(jobs)
        .set({ status: "failed" })
        .where(sql`${jobs.payload}->>'contractId' = ${id}`),
    );
    // updatedAt ist die echte Uhr (vor 2027) – also deutlich älter als 24 h; 1 Stunde reicht nicht
    await withShop(app, shop, (tx) =>
      tx
        .update(billingCycles)
        .set({ updatedAt: at("2027-03-15T05:10:00Z") })
        .where(eq(billingCycles.contractId, id)),
    );
    expect(
      (await plan(shop, at("2027-03-15T08:00:00Z"))).stale.map((s) => s.contractId),
    ).not.toContain(id);
    expect((await plan(shop, at("2027-03-16T06:00:00Z"))).stale).toContainEqual({
      contractId: id,
      cycle: 2,
      attempt: 1,
    });
  });

  it("Rücklastschrift: Abo pausiert, nächster Zyklus fällt aus, Mail – nur einmal", async () => {
    const id = await sepa();
    await plan(shop, at("2027-03-15T05:10:00Z"));
    await withShop(app, shop, (tx) =>
      completeCycle(
        tx,
        shop,
        { contractId: id, cycle: 2, orderGid: null, attemptGid: null },
        CHARGE,
      ),
    );
    // nächster Zyklus schon angelegt (Vorlauf für April)
    await plan(shop, at("2027-04-14T06:00:00Z"));
    const input = { contractId: id, cycle: 2, reason: "Rücklastschrift (MD06)", code: "MD06" };
    const now = at("2027-04-15T09:00:00Z");
    expect(await withShop(app, shop, (tx) => chargebackCycle(tx, shop, input, now))).toBe(true);
    expect(await withShop(app, shop, (tx) => chargebackCycle(tx, shop, input, now))).toBe(false);
    const all = await cycles(shop, id);
    expect(all.map((c) => [c.cycle, c.status])).toEqual([
      [2, "paid"],
      [3, "skipped"],
    ]);
    expect(all[0]!.chargedBackAt).not.toBeNull();
    expect(await withShop(app, shop, (tx) => getContract(tx, id))).toMatchObject({
      status: "paused",
    });
    expect(await jobsFor(shop, CONTRACT_STATUS_JOB, id)).toHaveLength(1);
    const sent = await withShop(app, shop, (tx) => listMails(tx, id));
    expect(sent.filter((m) => m.template === "subscription_chargeback")).toHaveLength(1);
  });

  it("Zugänge beim Anbieter: verschlüsselt, je Shop getrennt, ohne Geheimnisse in der Liste", async () => {
    const other = await newShop("wegb-other");
    await withShop(app, shop, (tx) =>
      saveProviderAccount(
        tx,
        shop,
        {
          provider: "gocardless",
          sandbox: true,
          credentials: { accessToken: "geheim", webhookSecret: "w" },
        },
        keyring,
      ),
    );
    const raw = await owner.execute(
      sql`select credentials_encrypted from provider_accounts where shop_id = ${shop}`,
    );
    expect(JSON.stringify(raw)).not.toContain("geheim");
    expect(
      (await withShop(app, shop, (tx) => getProviderAccount(tx, shop, "gocardless", keyring)))
        ?.credentials.accessToken,
    ).toBe("geheim");
    expect(
      await withShop(app, other, (tx) => getProviderAccount(tx, other, "gocardless", keyring)),
    ).toBeNull();
    expect(await withShop(app, other, (tx) => listProviderAccounts(tx))).toEqual([]);
    expect(await withShop(app, shop, (tx) => listProviderAccounts(tx))).toMatchObject([
      { provider: "gocardless", sandbox: true },
    ]);
    // Wert lässt sich nicht in einen anderen Shop kopieren (Kontext im Schlüssel)
    await owner.execute(
      sql`insert into provider_accounts (shop_id, provider, credentials_encrypted)
          select ${other}, provider, credentials_encrypted from provider_accounts where shop_id = ${shop}`,
    );
    await expect(
      withShop(app, other, (tx) => getProviderAccount(tx, other, "gocardless", keyring)),
    ).rejects.toThrow();
  });
});

describe("Wiederkehrende Jobs je Shop", () => {
  it("höchstens einer wartet je Shop und Typ", async () => {
    const type = `planner-${run}`;
    const first = await enqueueShopJobs(app, type, 60);
    expect(first).toBeGreaterThanOrEqual(1);
    expect(await enqueueShopJobs(app, type, 60)).toBe(0);
  });
});
