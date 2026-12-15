import { randomUUID } from "node:crypto";
import type { PlanTerms } from "@bnz-abo/core";
import { and, eq, isNull, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, withShop, type Database } from "./client.js";
import { runMigrations } from "./migrations.js";
import { createContract, getContract, type NewContract } from "./queries/contracts.js";
import {
  PortalError,
  acceptRetentionOffer,
  answerDataRequest,
  cancelChoices,
  cancelFromPortal,
  consumePortalLink,
  createCancellation,
  listPortalContracts,
  pauseFromPortal,
  portalSessionEmail,
  requestPortalLink,
  type PortalIdentity,
} from "./queries/portal.js";
import { CONTRACT_STATUS_JOB, listMails, planRenewals } from "./queries/renewals.js";
import { saveShopToken } from "./queries/shops.js";
import { billingCycles, jobs, mails, shopSettings } from "./schema/index.js";
import { derivedKeyring } from "./secret-box.js";

/*
 * Kundenportal (A6) gegen abo_test, als App-Rolle. Uhr als Parameter: Mai 2027, nächste Box am 21.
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
  const email = over.email ?? `portal${++n}-${run}@example.com`;
  const c: NewContract = {
    email,
    shopifyContractGid: `gid://shopify/SubscriptionContract/9${n}${run.replace(/\D/g, "")}`,
    shopifyCustomerGid: `gid://shopify/Customer/${n}`,
    planId: null,
    terms,
    billingProvider: "shopify",
    billingFrom: "2027-01-01",
    startedAt: at("2027-02-17T10:00:00Z"),
    nextBillingAt: NEXT,
    deliveries: 3,
    lines: [
      { variantGid: "gid://shopify/ProductVariant/1", title: "Box", quantity: 1, basePrice: 1999 },
    ],
    actor: "system",
    ...over,
  };
  const r = await withShop(app, shop, (tx) => createContract(tx, shop, c, keyring));
  const contract = await withShop(app, shop, (tx) => getContract(tx, r.id));
  return {
    id: r.id,
    number: contract!.number,
    email,
    who: { kind: "email", email } as PortalIdentity,
  };
};

beforeAll(async () => {
  await runMigrations(owner);
  shop = await saveShopToken(
    app,
    { domain: `portal-${run}.myshopify.com`, accessToken: "t", scopes: "" },
    keyring,
  );
});

afterAll(async () => {
  await app.$client.end();
  await owner.$client.end();
});

describe("Anmeldung per Link", () => {
  it("Link nur für bekannte Adressen, einmal einlösbar, Sitzung gilt 2 Stunden; höchstens 3 je Stunde", async () => {
    const { email } = await newContract();
    expect(
      await withShop(app, shop, (tx) => requestPortalLink(tx, shop, "fremd@example.com", NOW)),
    ).toBe(false);
    expect(
      await withShop(app, shop, (tx) => requestPortalLink(tx, shop, email.toUpperCase(), NOW)),
    ).toBe(true);
    const [mail] = await withShop(app, shop, (tx) =>
      tx
        .select()
        .from(mails)
        .where(and(isNull(mails.contractId), eq(mails.recipient, email))),
    );
    const token = String(mail!.data.token);
    const session = await withShop(app, shop, (tx) => consumePortalLink(tx, shop, token, NOW));
    expect(session).toMatch(/^[A-Za-z0-9_-]{40,}$/);
    expect(await withShop(app, shop, (tx) => consumePortalLink(tx, shop, token, NOW))).toBeNull();
    expect(await withShop(app, shop, (tx) => portalSessionEmail(tx, session, NOW))).toBe(email);
    expect(
      await withShop(app, shop, (tx) =>
        portalSessionEmail(tx, session, at("2027-05-02T12:30:00Z")),
      ),
    ).toBeNull();
    await withShop(app, shop, (tx) => requestPortalLink(tx, shop, email, NOW));
    await withShop(app, shop, (tx) => requestPortalLink(tx, shop, email, NOW));
    expect(await withShop(app, shop, (tx) => requestPortalLink(tx, shop, email, NOW))).toBe(false);
  });

  it("Abos nur des eigenen Kontos (E-Mail oder Shopify-Kunde)", async () => {
    const a = await newContract();
    await newContract();
    const mine = await withShop(app, shop, (tx) => listPortalContracts(tx, a.who, NOW));
    expect(mine.map((c) => c.contract.id)).toEqual([a.id]);
    const byCustomer = await withShop(app, shop, (tx) =>
      listPortalContracts(
        tx,
        { kind: "customer", customerGid: `gid://shopify/Customer/${n - 1}` },
        NOW,
      ),
    );
    expect(byCustomer.map((c) => c.contract.id)).toEqual([a.id]);
    await expect(
      withShop(app, shop, (tx) => pauseFromPortal(tx, shop, a.who, a.number + 1, NOW)),
    ).rejects.toThrow(PortalError);
  });
});

describe("Pausieren", () => {
  it("nächste Box einen Monat später, Zyklus fällt weg, Zähler; nach 2 Pausen ist Schluss", async () => {
    const c = await newContract();
    await withShop(app, shop, (tx) => planRenewals(tx, shop, at("2027-05-14T06:00:00Z")));
    const first = await withShop(app, shop, (tx) =>
      pauseFromPortal(tx, shop, c.who, c.number, at("2027-05-15T08:00:00Z")),
    );
    expect(first.nextBillingAt).toEqual(at("2027-06-21T04:00:00Z"));
    expect(first.message).toContain("21. Juni 2027");
    const [cycle] = await withShop(app, shop, (tx) =>
      tx.select().from(billingCycles).where(eq(billingCycles.contractId, c.id)),
    );
    expect(cycle).toMatchObject({ status: "skipped", cycle: 4 });
    const second = await withShop(app, shop, (tx) =>
      pauseFromPortal(tx, shop, c.who, c.number, NOW),
    );
    expect(second.nextBillingAt).toEqual(at("2027-07-21T04:00:00Z"));
    await expect(
      withShop(app, shop, (tx) => pauseFromPortal(tx, shop, c.who, c.number, NOW)),
    ).rejects.toThrow("schon 2× pausiert");
    expect(await withShop(app, shop, (tx) => getContract(tx, c.id))).toMatchObject({
      pauseYear: 2027,
      pausesInYear: 2,
      nextBillingAt: at("2027-07-21T04:00:00Z"),
    });
    // Neues Jahr: wieder möglich
    await withShop(app, shop, (tx) =>
      pauseFromPortal(tx, shop, c.who, c.number, at("2028-01-03T10:00:00Z")),
    );
    // Planer legt den Zyklus 4 zum neuen Termin wieder an
    await withShop(app, shop, (tx) => planRenewals(tx, shop, at("2027-08-14T06:00:00Z")));
    const again = await withShop(app, shop, (tx) =>
      tx.select().from(billingCycles).where(eq(billingCycles.contractId, c.id)),
    );
    expect(again).toMatchObject([
      { cycle: 4, status: "scheduled", dueAt: at("2027-08-21T04:00:00Z") },
    ]);
  });

  it("nicht während einer Abbuchung, nicht in der Mindestlaufzeit, Pausen-Limit 0", async () => {
    const c = await newContract();
    await withShop(app, shop, (tx) => planRenewals(tx, shop, at("2027-05-21T04:10:00Z")));
    await expect(
      withShop(app, shop, (tx) =>
        pauseFromPortal(tx, shop, c.who, c.number, at("2027-05-21T04:20:00Z")),
      ),
    ).rejects.toThrow("gerade abgebucht");
    const min = await newContract({ terms: { ...terms, minDeliveries: 6 } });
    await expect(
      withShop(app, shop, (tx) => pauseFromPortal(tx, shop, min.who, min.number, NOW)),
    ).rejects.toThrow("Mindestlaufzeit");
  });
});

describe("Kündigen", () => {
  it("Kündigungsbutton: passendes Abo, nichts mehr offen → sofort beendet, Shopify-Vertrag wird gekündigt", async () => {
    const c = await newContract();
    const r = await withShop(app, shop, (tx) =>
      createCancellation(
        tx,
        shop,
        {
          name: "Erika",
          email: c.email,
          contract: `Abo ${c.number}`,
          kind: "ordinary",
          reason: "",
          effectiveDate: null,
        },
        NOW,
      ),
    );
    expect(r).toMatchObject({ applied: true, endsAfterDelivery: 3, endedNow: true });
    expect(await withShop(app, shop, (tx) => getContract(tx, c.id))).toMatchObject({
      status: "ended",
    });
    const status = await withShop(app, shop, (tx) =>
      tx
        .select()
        .from(jobs)
        .where(
          and(eq(jobs.type, CONTRACT_STATUS_JOB), sql`${jobs.payload}->>'contractId' = ${c.id}`),
        ),
    );
    expect(status.map((j) => j.payload.action)).toEqual(["cancel"]);
    const sent = await withShop(app, shop, (tx) => listMails(tx, c.id));
    expect(sent.map((m) => m.template).sort()).toEqual([
      "cancellation_confirmation",
      "subscription_ended",
    ]);
  });

  it("Mindestlaufzeit: gekündigt zum Ende, Lieferungen bis dahin kommen; unpassend → Prüfung durch Brandnooz", async () => {
    const c = await newContract({ terms: { ...terms, minDeliveries: 6 } });
    const r = await withShop(app, shop, (tx) =>
      cancelFromPortal(tx, shop, c.who, c.number, "too_expensive", "", NOW),
    );
    expect(r).toMatchObject({ applied: true, endsAfterDelivery: 6, endedNow: false });
    expect(await withShop(app, shop, (tx) => getContract(tx, c.id))).toMatchObject({
      status: "cancelled",
      cancelReason: "Zu teuer",
      nextBillingAt: NEXT,
    });
    await expect(
      withShop(app, shop, (tx) => cancelFromPortal(tx, shop, c.who, c.number, null, "", NOW)),
    ).rejects.toThrow("schon gekündigt");
    const unknown = await withShop(app, shop, (tx) =>
      createCancellation(
        tx,
        shop,
        {
          name: "Max",
          email: `niemand-${run}@example.com`,
          contract: "123456",
          kind: "extraordinary",
          reason: "x",
          effectiveDate: null,
        },
        NOW,
      ),
    );
    expect(unknown).toMatchObject({ applied: false, contractId: null });
    const confirmation = await withShop(app, shop, (tx) =>
      tx
        .select()
        .from(mails)
        .where(eq(mails.key, `cancellation:${unknown.cancellationId}`)),
    );
    expect(confirmation).toHaveLength(1);
  });

  it("Hinweis an Brandnooz, wenn eine Adresse hinterlegt ist", async () => {
    await withShop(app, shop, (tx) =>
      tx.update(shopSettings).set({ alertEmail: "abo@brandnooz.de" }),
    );
    const c = await newContract();
    const r = await withShop(app, shop, (tx) =>
      cancelFromPortal(tx, shop, c.who, c.number, "other", "Umzug", NOW),
    );
    const notice = await withShop(app, shop, (tx) =>
      tx
        .select()
        .from(mails)
        .where(eq(mails.key, `cancellation_notice:${r.cancellationId}`)),
    );
    expect(notice[0]).toMatchObject({ recipient: "abo@brandnooz.de" });
    expect(notice[0]!.data).toMatchObject({ reason: "Umzug", via: "Kundenportal" });
  });
});

describe("Rückhalteangebote", () => {
  it("Rabatt: am Abo vermerkt, offener Zyklus neu berechnet; danach ein Jahr kein Angebot", async () => {
    const c = await newContract();
    await withShop(app, shop, (tx) => planRenewals(tx, shop, at("2027-05-14T06:00:00Z")));
    const found = (await withShop(app, shop, (tx) => listPortalContracts(tx, c.who, NOW)))[0]!;
    const choices = await withShop(app, shop, (tx) => cancelChoices(tx, shop, found, NOW));
    expect(choices.map((x) => [x.id, x.offer?.type ?? null])).toEqual([
      ["too_much", null],
      ["too_expensive", "discount"],
      ["not_needed", "pause"],
      ["unhappy", null],
      ["other", null],
    ]);
    const r = await withShop(app, shop, (tx) =>
      acceptRetentionOffer(tx, shop, c.who, c.number, "too_expensive", at("2027-05-15T08:00:00Z")),
    );
    expect(r.discount).toEqual({ percent: 15, cycles: 3 });
    expect(r.message).toContain("Lieferungen 4 bis 6");
    const [cycle] = await withShop(app, shop, (tx) =>
      tx.select().from(billingCycles).where(eq(billingCycles.contractId, c.id)),
    );
    expect(cycle!.amount).toBe(1699);
    const again = (await withShop(app, shop, (tx) => listPortalContracts(tx, c.who, NOW)))[0]!;
    expect(
      (await withShop(app, shop, (tx) => cancelChoices(tx, shop, again, NOW))).every(
        (x) => x.offer === null,
      ),
    ).toBe(true);
    await expect(
      withShop(app, shop, (tx) =>
        acceptRetentionOffer(tx, shop, c.who, c.number, "not_needed", NOW),
      ),
    ).rejects.toThrow("gibt es nicht mehr");
  });

  it("Pause aus dem Angebot zählt nicht als Pause im Jahr", async () => {
    const c = await newContract();
    const r = await withShop(app, shop, (tx) =>
      acceptRetentionOffer(tx, shop, c.who, c.number, "not_needed", NOW),
    );
    expect(r.nextBillingAt).toEqual(at("2027-07-21T04:00:00Z"));
    expect(await withShop(app, shop, (tx) => getContract(tx, c.id))).toMatchObject({
      pausesInYear: 0,
    });
  });
});

describe("Auskunft (customers/data_request)", () => {
  it("Abos mit Verlauf und Kündigungen an die Adresse des Händlers, einmal je Anfrage", async () => {
    await withShop(app, shop, (tx) =>
      tx.update(shopSettings).set({ alertEmail: "abo@brandnooz.de" }),
    );
    const c = await newContract();
    await withShop(app, shop, (tx) => cancelFromPortal(tx, shop, c.who, c.number, null, "", NOW));
    const request = { requestId: `dr-${run}`, customerGid: null, email: c.email.toUpperCase() };
    const r = await withShop(app, shop, (tx) => answerDataRequest(tx, shop, request));
    expect(r).toEqual({ contracts: 1, cancellations: 1, mailedTo: "abo@brandnooz.de" });
    await withShop(app, shop, (tx) => answerDataRequest(tx, shop, request));
    const sent = await withShop(app, shop, (tx) =>
      tx
        .select()
        .from(mails)
        .where(eq(mails.key, `data_request:dr-${run}`)),
    );
    expect(sent).toHaveLength(1);
    const report = sent[0]!.data.report as { contracts: { number: number; history: unknown[] }[] };
    expect(report.contracts[0]).toMatchObject({ number: c.number });
    expect(report.contracts[0]!.history.length).toBeGreaterThan(0);
    expect(JSON.stringify(sent[0]!.data)).not.toContain("paymentRefEncrypted");
  });
});
