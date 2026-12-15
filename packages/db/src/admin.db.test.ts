import { randomUUID } from "node:crypto";
import type { PlanTerms } from "@bnz-abo/core";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, withShop, type Database } from "./client.js";
import { runMigrations } from "./migrations.js";
import {
  adminMetrics,
  applyBulk,
  billingCalendar,
  cancelByMerchant,
  contractCounts,
  decideCancellation,
  finishRefund,
  forecastMonths,
  getContractDetail,
  getRefundForJob,
  listContracts,
  listOutbox,
  pauseByMerchant,
  previewBulk,
  requestRefund,
  rescheduleByMerchant,
  resumeByMerchant,
  retryNow,
  saveMailTemplateText,
  listMailTemplateTexts,
  type Staff,
} from "./queries/admin.js";
import { createContract, getContract, type NewContract } from "./queries/contracts.js";
import { PortalError, createCancellation } from "./queries/portal.js";
import { CONTRACT_STATUS_JOB } from "./queries/renewals.js";
import { saveShopToken } from "./queries/shops.js";
import { billingCycles, contractEvents, jobs, mails } from "./schema/index.js";
import { derivedKeyring } from "./secret-box.js";

/*
 * Admin (A7) gegen abo_test, als App-Rolle. Uhr als Parameter: Mai 2027, nächste Abbuchung am 21.
 * Jeder Test legt eigene Abos an; die Liste wird über die E-Mail-Adresse des Laufs gefiltert.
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
const at = (iso: string) => new Date(iso);
const NOW = at("2027-05-02T10:00:00Z");
const NEXT = at("2027-05-21T04:00:00Z");
const staff: Staff = { staffId: "42" };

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
const newContract = async (over: Partial<NewContract> = {}) => {
  const email = over.email ?? `admin${++n}-${run}@example.com`;
  const c: NewContract = {
    email,
    shopifyContractGid: `gid://shopify/SubscriptionContract/8${n}${run.replace(/\D/g, "")}`,
    shopifyCustomerGid: `gid://shopify/Customer/${n}`,
    planId: null,
    terms,
    billingProvider: "shopify",
    billingFrom: "2027-01-01",
    startedAt: at("2027-02-17T10:00:00Z"),
    nextBillingAt: NEXT,
    deliveries: 3,
    lines: [
      {
        variantGid: "gid://shopify/ProductVariant/1",
        title: "Classic Box",
        sku: `BOX-${run}`,
        quantity: 1,
        basePrice: 1999,
      },
    ],
    actor: "system",
    ...over,
  };
  const r = await withShop(app, shop, (tx) => createContract(tx, shop, c, keyring));
  const contract = await withShop(app, shop, (tx) => getContract(tx, r.id));
  return { id: r.id, number: contract!.number, email };
};
const load = (id: string) => withShop(app, shop, (tx) => getContract(tx, id));
const cycle = (contractId: string, values: Partial<typeof billingCycles.$inferInsert> = {}) =>
  withShop(app, shop, (tx) =>
    tx.insert(billingCycles).values({
      shopId: shop,
      contractId,
      cycle: 4,
      dueAt: NEXT,
      amount: 1999,
      ...values,
    }),
  );
const statusJobs = (contractId: string) =>
  withShop(app, shop, (tx) =>
    tx
      .select()
      .from(jobs)
      .where(and(eq(jobs.type, CONTRACT_STATUS_JOB), eq(jobs.shopId, shop)))
      .then((rows) =>
        rows.filter((j) => (j.payload as { contractId?: string }).contractId === contractId),
      ),
  );

beforeAll(async () => {
  await runMigrations(owner);
  shop = await saveShopToken(
    app,
    { domain: `admin-${run}.myshopify.com`, accessToken: "t", scopes: "" },
    keyring,
  );
});

afterAll(async () => {
  await app.$client.end();
  await owner.$client.end();
});

describe("Liste und Filter", () => {
  it("sucht nach Nummer, E-Mail, SKU; filtert nach Status, Anbieter, Termin, Problemen", async () => {
    const a = await newContract();
    const b = await newContract({
      billingProvider: "gocardless",
      paymentRef: { provider: "gocardless", customerId: null, mandateId: "MD1" },
      nextBillingAt: at("2027-06-21T04:00:00Z"),
    });
    const c = await newContract({ status: "paused" });
    await cycle(c.id, { status: "failed", attempts: 3 });

    const list = (f: Parameters<typeof listContracts>[1]) =>
      withShop(app, shop, (tx) => listContracts(tx, { q: run, ...f }, NOW)).then((r) =>
        r.map((x) => x.number),
      );
    expect(await list({})).toEqual([c.number, b.number, a.number]);
    expect(
      await withShop(app, shop, (tx) => listContracts(tx, { q: String(a.number) }, NOW)).then((r) =>
        r.some((x) => x.id === a.id),
      ),
    ).toBe(true);
    expect(await list({ q: a.email.toUpperCase() })).toEqual([a.number]);
    expect(await list({ provider: "gocardless" })).toEqual([b.number]);
    expect(await list({ status: "paused" })).toEqual([c.number]);
    expect(await list({ dueWithinDays: 30 })).toEqual([a.number]);
    expect(await list({ dueOn: "2027-06-21" })).toEqual([b.number]);
    expect(await list({ problem: true })).toEqual([c.number]);

    const [row] = await withShop(app, shop, (tx) => listContracts(tx, { q: a.email }, NOW));
    expect(row).toMatchObject({ items: "1 × Classic Box", planName: "Monatlich", problem: false });

    const counts = await withShop(app, shop, (tx) => contractCounts(tx));
    expect(counts.byStatus.paused).toBeGreaterThanOrEqual(1);
    expect(counts.problem).toBeGreaterThanOrEqual(1);
  });
});

describe("Pausieren und Fortsetzen", () => {
  it("pausiert bis auf Weiteres, lässt den offenen Zyklus aus und setzt zum gewählten Tag fort", async () => {
    const { id } = await newContract();
    await cycle(id);
    const paused = await withShop(app, shop, (tx) => pauseByMerchant(tx, shop, id, staff, NOW));
    expect(paused.shopifyStatus).toBe("pause");
    expect((await load(id))?.status).toBe("paused");
    const detail = await withShop(app, shop, (tx) => getContractDetail(tx, id));
    expect(detail?.cycles[0]?.status).toBe("skipped");
    expect(detail?.events[0]).toMatchObject({ type: "paused", actor: "merchant" });
    expect(detail?.events[0]?.details).toMatchObject({ via: "Admin", staffId: "42" });

    await expect(
      withShop(app, shop, (tx) => resumeByMerchant(tx, shop, id, "2027-05-01", staff, NOW)),
    ).rejects.toThrow("Zukunft");
    const resumed = await withShop(app, shop, (tx) =>
      resumeByMerchant(tx, shop, id, "2027-06-21", staff, NOW),
    );
    expect(resumed.shopifyStatus).toBe("activate");
    // Uhrzeit des bisherigen Termins bleibt (Abbuchung früh am Morgen)
    expect(resumed.nextBillingAt?.toISOString()).toBe("2027-06-21T04:00:00.000Z");
    expect(await load(id)).toMatchObject({ status: "active" });
  });

  it("verweigert Änderungen, während abgebucht wird", async () => {
    const { id } = await newContract();
    await cycle(id, { status: "charging" });
    await expect(
      withShop(app, shop, (tx) => pauseByMerchant(tx, shop, id, staff, NOW)),
    ).rejects.toThrow(PortalError);
    await expect(
      withShop(app, shop, (tx) => rescheduleByMerchant(tx, shop, id, "2027-05-28", staff, NOW)),
    ).rejects.toThrow("abgebucht");
  });

  it("verschiebt den Termin und benachrichtigt den Kunden", async () => {
    const { id } = await newContract();
    const change = await withShop(app, shop, (tx) =>
      rescheduleByMerchant(tx, shop, id, "2027-05-28", staff, NOW),
    );
    expect(change.nextBillingAt?.toISOString()).toBe("2027-05-28T04:00:00.000Z");
    const outbox = await withShop(app, shop, (tx) =>
      tx.select().from(mails).where(eq(mails.contractId, id)),
    );
    expect(outbox.map((m) => m.template)).toContain("subscription_changed");
  });
});

describe("Kündigen durch den Shop", () => {
  it("regulär zum Ende der Mindestlaufzeit, sofort beendet mit Shopify-Job", async () => {
    const min = await newContract({ terms: { ...terms, minDeliveries: 6 } });
    const regular = await withShop(app, shop, (tx) =>
      cancelByMerchant(tx, shop, min.id, "regular", "Kunde hat angerufen", staff, NOW),
    );
    expect(regular.message).toContain("nach der 6. Lieferung");
    expect(await load(min.id)).toMatchObject({ status: "cancelled", endsAfterDelivery: 6 });

    const now = await newContract();
    await cycle(now.id);
    const ended = await withShop(app, shop, (tx) =>
      cancelByMerchant(tx, shop, now.id, "now", "Betrug", staff, NOW),
    );
    expect(ended.message).toContain("beendet");
    expect(await load(now.id)).toMatchObject({ status: "ended", nextBillingAt: null });
    expect((await statusJobs(now.id)).map((j) => j.payload)).toEqual([
      { contractId: now.id, action: "cancel" },
    ]);
  });

  it("ein pausiertes Abo endet sofort", async () => {
    const { id } = await newContract({ status: "paused", terms: { ...terms, minDeliveries: 6 } });
    await withShop(app, shop, (tx) => cancelByMerchant(tx, shop, id, "regular", "", staff, NOW));
    expect((await load(id))?.status).toBe("ended");
  });
});

describe("Kündigungen prüfen", () => {
  it("außerordentlich übernommen: sofort beendet, Kunde bekommt Mail", async () => {
    const c = await newContract();
    const r = await withShop(app, shop, (tx) =>
      createCancellation(
        tx,
        shop,
        {
          name: "Erika",
          email: c.email,
          contract: String(c.number),
          kind: "extraordinary",
          reason: "Umzug ins Ausland",
          effectiveDate: null,
        },
        NOW,
      ),
    );
    expect(r.applied).toBe(false);
    expect(
      await withShop(app, shop, (tx) => listContracts(tx, { q: c.email, review: true }, NOW)),
    ).toHaveLength(1);
    const result = await withShop(app, shop, (tx) =>
      decideCancellation(tx, shop, r.cancellationId, "accepted", "", null, staff, NOW),
    );
    expect(result.change?.message).toContain("beendet");
    expect((await load(c.id))?.status).toBe("ended");
    const decided = await withShop(app, shop, (tx) =>
      tx
        .select()
        .from(mails)
        .where(eq(mails.key, `cancellation_decided:${r.cancellationId}`)),
    );
    expect(decided[0]?.data).toMatchObject({ decision: "accepted" });
    await expect(
      withShop(app, shop, (tx) =>
        decideCancellation(tx, shop, r.cancellationId, "rejected", "x", null, staff, NOW),
      ),
    ).rejects.toThrow("schon erledigt");
  });

  it("ohne passendes Abo: über die Nummer zuordnen; Wunschtermin bestimmt das Ende", async () => {
    const c = await newContract();
    const r = await withShop(app, shop, (tx) =>
      createCancellation(
        tx,
        shop,
        {
          name: "Max",
          email: `tippfehler-${run}@example.com`,
          contract: "Abo von Max",
          kind: "ordinary",
          reason: "",
          effectiveDate: "2027-07-01",
        },
        NOW,
      ),
    );
    expect(r.contractId).toBeNull();
    await expect(
      withShop(app, shop, (tx) =>
        decideCancellation(tx, shop, r.cancellationId, "accepted", "", null, staff, NOW),
      ),
    ).rejects.toThrow("Abo-Nummer");
    await withShop(app, shop, (tx) =>
      decideCancellation(tx, shop, r.cancellationId, "accepted", "", c.number, staff, NOW),
    );
    // Termine 21.05. und 21.06. liegen vor dem 1.7. → endet nach der 5. Lieferung
    expect(await load(c.id)).toMatchObject({ status: "cancelled", endsAfterDelivery: 5 });
  });

  it("ablehnen nur mit Begründung", async () => {
    const c = await newContract();
    const r = await withShop(app, shop, (tx) =>
      createCancellation(
        tx,
        shop,
        {
          name: "Eva",
          email: c.email,
          contract: String(c.number),
          kind: "extraordinary",
          reason: "keine Lust",
          effectiveDate: null,
        },
        NOW,
      ),
    );
    await expect(
      withShop(app, shop, (tx) =>
        decideCancellation(tx, shop, r.cancellationId, "rejected", " ", null, staff, NOW),
      ),
    ).rejects.toThrow("Grund");
    await withShop(app, shop, (tx) =>
      decideCancellation(
        tx,
        shop,
        r.cancellationId,
        "rejected",
        "Kein wichtiger Grund – ordentlich zum 21.06. möglich.",
        null,
        staff,
        NOW,
      ),
    );
    expect((await load(c.id))?.status).toBe("active");
  });
});

describe("Zahlungsprobleme", () => {
  it("Wiederholung jetzt statt zum geplanten Termin", async () => {
    const { id } = await newContract();
    await expect(withShop(app, shop, (tx) => retryNow(tx, shop, id, staff, NOW))).rejects.toThrow(
      "keine Wiederholung",
    );
    await cycle(id, { attempts: 1, retryAt: at("2027-05-24T04:00:00Z") });
    const change = await withShop(app, shop, (tx) => retryNow(tx, shop, id, staff, NOW));
    expect(change.planNow).toBe(true);
    const [row] = await withShop(app, shop, (tx) =>
      tx.select().from(billingCycles).where(eq(billingCycles.contractId, id)),
    );
    expect(row?.retryAt?.toISOString()).toBe(NOW.toISOString());
  });

  it("Erstattung nur bei Weg B, höchstens der abgebuchte Betrag", async () => {
    const a = await newContract();
    await cycle(a.id, { cycle: 3, status: "paid", providerPaymentId: "x" });
    await expect(
      withShop(app, shop, (tx) =>
        requestRefund(
          tx,
          shop,
          { contractId: a.id, cycle: 3, amount: 100, reason: "" },
          staff,
          NOW,
        ),
      ),
    ).rejects.toThrow("Shopify");

    const b = await newContract({
      billingProvider: "adyen",
      paymentRef: { provider: "adyen", shopperReference: "s", storedPaymentMethodId: "p" },
    });
    await cycle(b.id, { cycle: 3, status: "paid", providerPaymentId: "PSP1" });
    const refund = await withShop(app, shop, (tx) =>
      requestRefund(
        tx,
        shop,
        { contractId: b.id, cycle: 3, amount: 1500, reason: "Box beschädigt" },
        staff,
        NOW,
      ),
    );
    await expect(
      withShop(app, shop, (tx) =>
        requestRefund(
          tx,
          shop,
          { contractId: b.id, cycle: 3, amount: 500, reason: "" },
          staff,
          NOW,
        ),
      ),
    ).rejects.toThrow("4,99");
    const job = await withShop(app, shop, (tx) => getRefundForJob(tx, refund.id));
    expect(job?.paymentId).toBe("PSP1");
    await withShop(app, shop, (tx) => finishRefund(tx, refund, { refundId: "RF1" }, NOW));
    const detail = await withShop(app, shop, (tx) => getContractDetail(tx, b.id));
    expect(detail?.refunds[0]).toMatchObject({ status: "done", providerRefundId: "RF1" });
    expect(detail?.events.map((e) => e.type)).toEqual(
      expect.arrayContaining(["refund_requested", "refunded"]),
    );
  });
});

describe("Massenaktionen", () => {
  it("Vorschau zeigt, was passiert; Anwenden wie die Einzelaktion", async () => {
    const a = await newContract();
    const b = await newContract({ status: "paused" });
    const preview = await withShop(app, shop, (tx) =>
      previewBulk(tx, [a.id, b.id], { action: "shift", days: 7 }, NOW),
    );
    expect(preview.map((p) => [p.number, p.ok])).toEqual([
      [a.number, true],
      [b.number, false],
    ]);
    expect(preview[1]?.note).toBe("keine weitere Abbuchung");
    const change = await withShop(app, shop, (tx) =>
      applyBulk(tx, shop, a.id, { action: "shift", days: 7 }, staff, NOW),
    );
    expect(change.nextBillingAt?.toISOString()).toBe("2027-05-28T04:00:00.000Z");
  });
});

describe("Kalender, Prognose, Auswertung", () => {
  it("rechnet Termine voraus und trennt die Altplattform ab", async () => {
    const shop2 = await saveShopToken(
      app,
      { domain: `admin2-${run}.myshopify.com`, accessToken: "t", scopes: "" },
      keyring,
    );
    const make = (over: Partial<NewContract>) =>
      withShop(app, shop2, (tx) =>
        createContract(
          tx,
          shop2,
          {
            email: `k-${randomUUID()}@example.com`,
            planId: null,
            terms,
            billingProvider: "shopify",
            billingFrom: "2027-01-01",
            startedAt: at("2027-02-17T10:00:00Z"),
            nextBillingAt: NEXT,
            deliveries: 3,
            lines: [{ variantGid: "v", title: "Box", quantity: 1, basePrice: 2000 }],
            actor: "system",
            ...over,
          },
          keyring,
        ),
      );
    await make({});
    await make({ billingFrom: null });
    await make({
      status: "cancelled",
      endsAfterDelivery: 4,
      cancelledAt: at("2027-04-10T10:00:00Z"),
    });

    const days = await withShop(app, shop2, (tx) =>
      billingCalendar(tx, at("2027-05-01T00:00:00Z"), at("2027-06-30T23:00:00Z")),
    );
    expect(days.map((d) => [d.day, d.planned.count, d.planned.sum, d.legacy.count])).toEqual([
      ["2027-05-21", 2, 4000, 1],
      ["2027-06-21", 1, 2000, 1],
    ]);

    const months = await withShop(app, shop2, (tx) => forecastMonths(tx, 3, NOW));
    expect(months.map((m) => [m.month, m.app.sum, m.legacy.sum])).toEqual([
      ["2027-05", 4000, 2000],
      ["2027-06", 2000, 2000],
      ["2027-07", 2000, 2000],
    ]);

    const metrics = await withShop(app, shop2, (tx) => adminMetrics(tx, shop2, NOW));
    expect(metrics.running).toBe(3);
    expect(metrics.mrr).toBe(6000);
    expect(metrics.months.at(-2)).toMatchObject({ month: "2027-04", stopped: 1 });
  });

  it("Kündigungsgründe aus dem Portal werden auf den Grund aus der Liste gekürzt", async () => {
    const c = await newContract();
    await withShop(app, shop, (tx) =>
      cancelByMerchant(tx, shop, c.id, "regular", "Zu teuer: seit der Preiserhöhung", staff, NOW),
    );
    const metrics = await withShop(app, shop, (tx) => adminMetrics(tx, shop, NOW));
    expect(metrics.reasons.find((r) => r.reason.startsWith("Zu teuer"))?.reason).toBe("Zu teuer");
    const events = await withShop(app, shop, (tx) =>
      tx.select().from(contractEvents).where(eq(contractEvents.contractId, c.id)),
    );
    expect(events.some((e) => e.type === "cancelled")).toBe(true);
  });
});

describe("Mails", () => {
  it("Ausgang filtern, eigene Texte speichern und zurücksetzen", async () => {
    const { id } = await newContract();
    await withShop(app, shop, (tx) => pauseByMerchant(tx, shop, id, staff, NOW));
    const outbox = await withShop(app, shop, (tx) =>
      listOutbox(tx, { status: "pending", template: "subscription_changed" }),
    );
    expect(outbox.some((m) => m.mail.contractId === id)).toBe(true);

    const text = { subject: "Neu: {abo}", heading: "", intro: "Hallo {kunde}", outro: "" };
    await withShop(app, shop, (tx) => saveMailTemplateText(tx, shop, "subscription_changed", text));
    expect(await withShop(app, shop, (tx) => listMailTemplateTexts(tx))).toMatchObject([
      { key: "subscription_changed", subject: "Neu: {abo}" },
    ]);
    await withShop(app, shop, (tx) =>
      saveMailTemplateText(tx, shop, "subscription_changed", {
        subject: "",
        heading: "",
        intro: "",
        outro: "",
      }),
    );
    expect(await withShop(app, shop, (tx) => listMailTemplateTexts(tx))).toEqual([]);
  });
});
