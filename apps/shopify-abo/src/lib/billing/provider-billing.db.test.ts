import { randomUUID } from "node:crypto";
import type { PlanTerms } from "@bnz-abo/core";
import {
  CHARGE_JOB,
  PROVIDER_EVENT_JOB,
  PROVIDER_ORDER_JOB,
  and,
  billingCycles,
  createContract,
  createDb,
  eq,
  getContract,
  getProviderAccount,
  jobs,
  listMails,
  planRenewals,
  runMigrations,
  saveProviderAccount,
  saveShopToken,
  sql,
  withShop,
  type ChargeRequest,
  type Database,
  type ExternalProvider,
  type NewContract,
  type PaymentRef,
} from "@bnz-abo/db";
import { derivedKeyring } from "@bnz-abo/db/secret-box";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { AdminClient } from "../shopify/admin-api";
import { applyProviderEvent, chargeProviderCycle } from "./provider-billing";
import { acceptProviderWebhook } from "./provider-webhooks";
import { adyenItemSignature } from "./providers/adyen";
import { gocardlessSignature } from "./providers/gocardless";
import { providerClient, type Fetch, type PaymentEvent } from "./providers";
import { createProviderOrder } from "./shopify-billing";

/*
 * Abnahme A5 ohne Sandbox-Zugänge: je Anbieter ein Durchlauf mit echter Datenbank (abo_test, App-
 * Rolle) und echten Anbieter-Modulen; nur die HTTP-Antworten von Adyen, GoCardless, PayPal und
 * Shopify sind nachgebildet. Mit Zugängen folgt derselbe Durchlauf in der Sandbox.
 */
const OWNER_URL =
  process.env.TEST_MIGRATION_DATABASE_URL ??
  "postgres://abo_owner:abo_owner@localhost:5432/abo_test";
const APP_URL =
  process.env.TEST_DATABASE_URL ?? "postgres://abo_app:abo_app@localhost:5432/abo_test";

const owner = createDb(OWNER_URL, { max: 1 });
const app: Database = createDb(APP_URL, { max: 4 });
const keyring = derivedKeyring("test");
const run = randomUUID().slice(0, 8);
const at = (iso: string) => new Date(iso);
const DUE = at("2027-03-21T05:00:00Z");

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

/** Shopify: merkt sich die Aufrufe nach Operation; die Bestellung ist offen, bis bezahlt wird */
function fakeAdmin() {
  const calls: { op: string; vars: Record<string, unknown> }[] = [];
  const paid = new Set<string>();
  const answer = (op: string, vars: Record<string, unknown>): unknown => {
    switch (op) {
      case "AboNextBilling":
        return { subscriptionContractSetNextBillingDate: { userErrors: [] } };
      case "AboBillingAttempt":
        return {
          subscriptionBillingAttemptCreate: {
            subscriptionBillingAttempt: {
              id: `gid://shopify/SubscriptionBillingAttempt/${calls.length}`,
              idempotencyKey: (vars.input as { idempotencyKey: string }).idempotencyKey,
              state: {
                __typename: "SubscriptionBillingAttemptSuccessState",
                order: { id: `gid://shopify/Order/${String(vars.contractId).split("/").pop()}` },
              },
            },
            userErrors: [],
          },
        };
      case "AboOrderState": {
        const done = paid.has(String(vars.id));
        return {
          order: {
            displayFinancialStatus: done ? "PAID" : "PENDING",
            totalOutstandingSet: { shopMoney: { amount: done ? "0.00" : "19.99" } },
          },
        };
      }
      case "AboManualPayment":
        paid.add(String(vars.id));
        return { orderCreateManualPayment: { userErrors: [] } };
      case "AboPaymentOk":
        return { tagsAdd: { userErrors: [] } };
      default:
        throw new Error(`Unerwartete Operation ${op}`);
    }
  };
  const admin: AdminClient = {
    graphql: <T>(query: string, vars: Record<string, unknown> = {}) => {
      const op = /(?:query|mutation)\s+(\w+)/.exec(query)?.[1] ?? "?";
      calls.push({ op, vars });
      return Promise.resolve(answer(op, vars) as T);
    },
  };
  return { admin, calls, ops: () => calls.map((c) => c.op) };
}

/** Anbieter-HTTP: Antworten nach Pfad, Aufrufe mitschreiben */
function fakeHttp(route: (url: string, body: unknown) => { status?: number; body: unknown }) {
  const calls: { url: string; method: string; body: unknown }[] = [];
  const impl: Fetch = (url, init) => {
    const body =
      typeof init.body === "string" && init.body.startsWith("{")
        ? (JSON.parse(init.body) as unknown)
        : init.body;
    calls.push({ url, method: String(init.method), body });
    const r = route(url, body);
    return Promise.resolve(new Response(JSON.stringify(r.body), { status: r.status ?? 200 }));
  };
  return { impl, calls };
}

let shop = "";
let counter = 0;

async function newContract(provider: ExternalProvider, ref: PaymentRef): Promise<string> {
  const c: NewContract = {
    email: `wegb${++counter}@example.com`,
    shopifyContractGid: `gid://shopify/SubscriptionContract/${run.replace(/\D/g, "")}${counter}`,
    planId: null,
    terms,
    billingProvider: provider,
    paymentRef: ref,
    billingFrom: "2027-02-17",
    startedAt: at("2027-02-17T10:00:00Z"),
    nextBillingAt: DUE,
    deliveries: 1,
    lines: [
      { variantGid: "gid://shopify/ProductVariant/1", title: "Box", quantity: 1, basePrice: 1999 },
    ],
    actor: "import",
  };
  return withShop(app, shop, (tx) => createContract(tx, shop, c, keyring)).then((r) => r.id);
}

const plan = (now: Date) => withShop(app, shop, (tx) => planRenewals(tx, shop, now));
const cycleOf = (contractId: string, cycle = 2) =>
  withShop(app, shop, (tx) =>
    tx
      .select()
      .from(billingCycles)
      .where(and(eq(billingCycles.contractId, contractId), eq(billingCycles.cycle, cycle))),
  ).then((r) => r[0]!);
const queued = (type: string, contractId: string) =>
  withShop(app, shop, (tx) =>
    tx
      .select()
      .from(jobs)
      .where(and(eq(jobs.type, type), sql`${jobs.payload}->>'contractId' = ${contractId}`)),
  );

async function client(kind: ExternalProvider, fetchImpl: Fetch) {
  const account = await withShop(app, shop, (tx) => getProviderAccount(tx, shop, kind, keyring));
  return providerClient(account!, fetchImpl);
}

async function charge(
  kind: ExternalProvider,
  http: Fetch,
  admin: AdminClient,
  r: ChargeRequest,
  now: Date,
) {
  const provider = await client(kind, http);
  return withShop(app, shop, (tx) =>
    chargeProviderCycle({ admin, provider, providerKind: kind, keyring }, tx, shop, r, now),
  );
}

async function event(
  kind: ExternalProvider,
  http: Fetch,
  admin: AdminClient,
  e: PaymentEvent,
  now: Date,
) {
  const provider = await client(kind, http);
  return withShop(app, shop, (tx) =>
    applyProviderEvent({ admin, provider, providerKind: kind }, tx, shop, e, now),
  );
}

const ADYEN_HMAC = "44782DEF547AAA06C910C43932B1EB0C71FC68D9D0C057550C48EC2ACF6BA056";

beforeAll(async () => {
  await runMigrations(owner);
  shop = await saveShopToken(
    app,
    { domain: `wegb-${run}.myshopify.com`, accessToken: "t", scopes: "" },
    keyring,
  );
  await withShop(app, shop, async (tx) => {
    await saveProviderAccount(
      tx,
      shop,
      {
        provider: "adyen",
        sandbox: true,
        credentials: {
          apiKey: "k",
          merchantAccount: "BrandnoozDE",
          livePrefix: "",
          hmacKey: ADYEN_HMAC,
        },
      },
      keyring,
    );
    await saveProviderAccount(
      tx,
      shop,
      {
        provider: "gocardless",
        sandbox: true,
        credentials: { accessToken: "t", webhookSecret: "geheim" },
      },
      keyring,
    );
    await saveProviderAccount(
      tx,
      shop,
      {
        provider: "paypal_direct",
        sandbox: true,
        credentials: { clientId: "c", clientSecret: "s", webhookId: "W" },
      },
      keyring,
    );
  });
});

afterAll(async () => {
  await app.$client.end();
  await owner.$client.end();
});

describe("Abnahme A5: Durchlauf je Anbieter", () => {
  it("Adyen: Zahlung sofort, Bestellung in Shopify bezahlt mit payment-ok, Webhook doppelt, Chargeback", async () => {
    const id = await newContract("adyen", {
      provider: "adyen",
      shopperReference: "55120",
      storedPaymentMethodId: "TOKEN1",
    });
    await plan(at("2027-03-14T06:00:00Z"));
    expect(await queued(CHARGE_JOB, id)).toHaveLength(0); // Karte: erst am Termin
    const charging = await plan(at("2027-03-21T05:10:00Z"));
    const request = charging.charges.find((c) => c.contractId === id)!;
    expect(request).toEqual({ contractId: id, cycle: 2, attempt: 1 });

    const http = fakeHttp(() => ({
      body: { resultCode: "Authorised", pspReference: `PSP-A1-${run}` },
    }));
    const shopify = fakeAdmin();
    const now = at("2027-03-21T05:11:00Z");
    expect(await charge("adyen", http.impl, shopify.admin, request, now)).toMatchObject({
      paymentId: `PSP-A1-${run}`,
      outcome: "paid",
      nextBillingAt: "2027-04-21T04:00:00.000Z",
    });
    // Zweiter Job mit demselben Auftrag: veraltet, keine zweite Zahlung
    expect(await charge("adyen", http.impl, shopify.admin, request, now)).toEqual({
      note: "Auftrag veraltet",
    });
    expect(http.calls).toHaveLength(1);
    expect(shopify.ops()).toEqual([]);
    expect(await queued(PROVIDER_ORDER_JOB, id)).toHaveLength(1);

    // Bestellung in Shopify: unbezahlt anlegen, Zahlung eintragen, payment-ok
    const order = await withShop(app, shop, (tx) =>
      createProviderOrder(shopify.admin, tx, shop, { contractId: id, cycle: 2 }, now),
    );
    expect(order).toMatchObject({ method: "Adyen", recorded: 1999 });
    expect(shopify.ops()).toEqual([
      "AboBillingAttempt",
      "AboOrderState",
      "AboManualPayment",
      "AboPaymentOk",
      "AboNextBilling",
    ]);
    expect(shopify.calls[4]!.vars.date).toBe("2027-04-21T04:00:00.000Z");
    expect(shopify.calls[0]!.vars.input).toMatchObject({
      idempotencyKey: `${id}:2:order`,
      paymentProcessingPolicy: "SKIP_PAYMENT_AND_CREATE_UNPAID_ORDER",
    });
    expect(shopify.calls[3]!.vars.tags).toEqual(["payment-ok"]);
    // nochmal: nichts mehr zu tun
    expect(
      await withShop(app, shop, (tx) =>
        createProviderOrder(shopify.admin, tx, shop, { contractId: id, cycle: 2 }, now),
      ),
    ).toMatchObject({ note: "Bestellung schon angelegt" });
    expect((await cycleOf(id)).orderSyncedAt).not.toBeNull();

    // Webhook AUTHORISATION (dieselbe Zahlung) und später ein Chargeback – je Zustellung einmal
    const item = (over: Record<string, unknown>) => {
      const i: Record<string, unknown> = {
        pspReference: `PSP-A1-${run}`,
        merchantAccountCode: "BrandnoozDE",
        merchantReference: `${id}:2:1`,
        amount: { value: 1999, currency: "EUR" },
        eventCode: "AUTHORISATION",
        success: "true",
        ...over,
      };
      i.additionalData = { hmacSignature: adyenItemSignature(i, ADYEN_HMAC) };
      return { NotificationRequestItem: i };
    };
    const body = JSON.stringify({
      live: "false",
      notificationItems: [
        item({}),
        item({
          pspReference: `CB-1-${run}`,
          originalReference: `PSP-A1-${run}`,
          eventCode: "CHARGEBACK",
          reason: "Fraud",
        }),
      ],
    });
    const accept = () =>
      acceptProviderWebhook(
        { db: app, keyring },
        { slug: "adyen", shopId: shop, headers: new Headers(), rawBody: body },
      );
    expect(await accept()).toMatchObject({ status: "accepted", events: 2, fresh: 2 });
    expect(await accept()).toMatchObject({ status: "accepted", fresh: 0 });
    expect(
      await acceptProviderWebhook(
        { db: app, keyring },
        {
          slug: "adyen",
          shopId: shop,
          headers: new Headers(),
          rawBody: body.replace(`"value":1999`, `"value":1`),
        },
      ),
    ).toEqual({ status: "invalid" });

    const events = await withShop(app, shop, (tx) =>
      tx
        .select()
        .from(jobs)
        .where(
          and(
            eq(jobs.type, PROVIDER_EVENT_JOB),
            sql`${jobs.payload}->'event'->>'key' = ${`${id}:2:1`}`,
          ),
        ),
    );
    expect(events).toHaveLength(2);
    // Kennung für webhook_events im Payload: der Job vermerkt damit die Verarbeitung
    const ids = events.map((j) => String(j.payload.webhookId));
    expect(new Set(ids).size).toBe(2);
    for (const wid of ids) expect(wid).toMatch(/^adyen:.+:(AUTHORISATION|CHARGEBACK):/);
    const later = at("2027-04-02T10:00:00Z");
    const results = [];
    for (const job of events)
      results.push(
        await event(
          "adyen",
          http.impl,
          shopify.admin,
          (job.payload as { event: PaymentEvent }).event,
          later,
        ),
      );
    expect(results).toEqual([
      expect.objectContaining({ outcome: "paid", result: "already" }),
      expect.objectContaining({ outcome: "chargeback", result: "pausiert" }),
    ]);
    expect(await withShop(app, shop, (tx) => getContract(tx, id))).toMatchObject({
      status: "paused",
    });
    const mails = await withShop(app, shop, (tx) => listMails(tx, id));
    expect(mails.map((m) => m.template)).toContain("subscription_chargeback");
  });

  it("GoCardless: SEPA-Vorlauf, Fehlschlag mit Wiederholung, Bestätigung, Rücklastschrift; Altplattform ignoriert", async () => {
    const id = await newContract("gocardless", {
      provider: "gocardless",
      customerId: "CU1",
      mandateId: "MD1",
    });
    const lead = await plan(at("2027-03-15T05:10:00Z"));
    const first = lead.charges.find((c) => c.contractId === id)!;
    expect(first.attempt).toBe(1);

    let payment = 0;
    const http = fakeHttp((url) => {
      if (url.includes("/mandates/"))
        return {
          body: { mandates: { status: "active", next_possible_charge_date: "2027-03-19" } },
        };
      if (url.endsWith("/payments"))
        return {
          status: 201,
          body: { payments: { id: `PM-${++payment}`, status: "pending_submission" } },
        };
      const pm = url.split("/").pop()!;
      return {
        body: {
          payments: {
            id: pm,
            metadata: pm.startsWith("PM-") ? { abo_key: `${id}:2:${pm.slice(3)}` } : {},
          },
        },
      };
    });
    const shopify = fakeAdmin();
    expect(
      await charge("gocardless", http.impl, shopify.admin, first, at("2027-03-15T05:11:00Z")),
    ).toMatchObject({ paymentId: "PM-1", outcome: "pending" });
    expect(
      (http.calls[1]!.body as { payments: { charge_date: string } }).payments.charge_date,
    ).toBe("2027-03-21");

    // Webhook: failed (Konto nicht gedeckt) → Wiederholung +3 Tage nach dem Termin
    const signed = (events: unknown[]) => {
      const raw = JSON.stringify({ events });
      return {
        raw,
        headers: new Headers({ "webhook-signature": gocardlessSignature(raw, "geheim") }),
      };
    };
    const failed = signed([
      {
        id: `EV-F-${run}`,
        resource_type: "payments",
        action: "failed",
        links: { payment: "PM-1" },
        details: { cause: "insufficient_funds", reason_code: "AM04" },
      },
      // Zahlung der Altplattform im selben Konto: ohne Schlüssel – wird nicht angefasst
      {
        id: `EV-OLD-${run}`,
        resource_type: "payments",
        action: "confirmed",
        links: { payment: "OLD-9" },
      },
    ]);
    const accepted = await acceptProviderWebhook(
      { db: app, keyring, fetch: http.impl },
      { slug: "gocardless", shopId: shop, headers: failed.headers, rawBody: failed.raw },
    );
    expect(accepted).toMatchObject({ status: "accepted", fresh: 2 });
    const provider = await client("gocardless", http.impl);
    const events = (await provider.parseWebhook(failed.headers, failed.raw))!;
    expect(
      await event("gocardless", http.impl, shopify.admin, events[0]!, at("2027-03-24T09:00:00Z")),
    ).toMatchObject({
      outcome: "failed",
      result: "retry",
    });
    expect(
      await event("gocardless", http.impl, shopify.admin, events[1]!, at("2027-03-24T09:00:00Z")),
    ).toEqual({
      note: "Zahlung stammt nicht von dieser App",
    });
    const c1 = await cycleOf(id);
    expect(c1).toMatchObject({
      status: "scheduled",
      attempts: 1,
      lastError: "Konto nicht gedeckt",
    });

    // Wiederholung: neuer Versuch, neuer Schlüssel, so früh wie möglich
    const retry = await plan(at("2027-03-24T10:30:00Z"));
    const second = retry.charges.find((c) => c.contractId === id)!;
    expect(second).toEqual({ contractId: id, cycle: 2, attempt: 2 });
    await charge("gocardless", http.impl, shopify.admin, second, at("2027-03-24T10:31:00Z"));
    const post = http.calls.filter((c) => c.url.endsWith("/payments")).at(-1)!;
    expect(post.body).toMatchObject({
      payments: { charge_date: "2027-03-24", metadata: { abo_key: `${id}:2:2` } },
    });

    // confirmed → bezahlt, nächster Termin, Bestellung in Shopify folgt
    const confirmed = signed([
      {
        id: `EV-C-${run}`,
        resource_type: "payments",
        action: "confirmed",
        links: { payment: "PM-2" },
      },
    ]);
    const [ok] = (await provider.parseWebhook(confirmed.headers, confirmed.raw))!;
    expect(
      await event("gocardless", http.impl, shopify.admin, ok!, at("2027-03-29T09:00:00Z")),
    ).toMatchObject({
      outcome: "paid",
      result: "paid",
      nextBillingAt: "2027-04-21T04:00:00.000Z",
    });
    expect(await queued(PROVIDER_ORDER_JOB, id)).toHaveLength(1);

    // Späte Rücklastschrift: Abo ruht, Mandat wird nicht angefasst (kein Aufruf außer Nachfrage)
    const back = signed([
      {
        id: `EV-B-${run}`,
        resource_type: "payments",
        action: "charged_back",
        links: { payment: "PM-2" },
        details: { cause: "authorisation_disputed" },
      },
    ]);
    const [cb] = (await provider.parseWebhook(back.headers, back.raw))!;
    const before = http.calls.length;
    expect(
      await event("gocardless", http.impl, shopify.admin, cb!, at("2027-04-10T09:00:00Z")),
    ).toMatchObject({
      outcome: "chargeback",
    });
    expect(http.calls.slice(before).every((c) => c.method === "GET")).toBe(true);
    expect(await withShop(app, shop, (tx) => getContract(tx, id))).toMatchObject({
      status: "paused",
    });
  });

  it("PayPal direkt: drei Ablehnungen → pausiert, Mails je Versuch", async () => {
    const id = await newContract("paypal_direct", {
      provider: "paypal_direct",
      billingAgreementId: "B-1",
    });
    const http = fakeHttp((url) =>
      url.endsWith("/oauth2/token")
        ? { body: { access_token: "T", expires_in: 3600 } }
        : {
            status: 422,
            body: { name: "UNPROCESSABLE_ENTITY", details: [{ issue: "INSTRUMENT_DECLINED" }] },
          },
    );
    const shopify = fakeAdmin();
    const times = ["2027-03-21T05:10:00Z", "2027-03-24T05:30:00Z", "2027-03-28T05:30:00Z"];
    const outcomes = [];
    for (const t of times) {
      const r = (await plan(at(t))).charges.find((c) => c.contractId === id);
      expect(r).toBeDefined();
      outcomes.push(await charge("paypal_direct", http.impl, shopify.admin, r!, at(t)));
    }
    expect(outcomes.map((o) => o.result)).toEqual(["retry", "retry", "failed"]);
    expect(await withShop(app, shop, (tx) => getContract(tx, id))).toMatchObject({
      status: "paused",
    });
    const mails = await withShop(app, shop, (tx) => listMails(tx, id));
    expect(mails.filter((m) => m.template === "subscription_payment_failed")).toHaveLength(3);
    expect(shopify.ops()).toEqual([]);
  });

  it("Regel 2: Kohorte zurückgenommen → beim Anbieter wird nichts abgebucht", async () => {
    const id = await newContract("adyen", {
      provider: "adyen",
      shopperReference: "1",
      storedPaymentMethodId: "T",
    });
    const r = (await plan(at("2027-03-21T05:10:00Z"))).charges.find((c) => c.contractId === id)!;
    await owner.execute(sql`update contracts set billing_from = null where id = ${id}`);
    const http = fakeHttp(() => {
      throw new Error("darf nicht abbuchen");
    });
    expect(
      await charge("adyen", http.impl, fakeAdmin().admin, r, at("2027-03-21T05:11:00Z")),
    ).toMatchObject({
      skipped: "Kein Stichtag – die Altplattform rechnet ab",
    });
    expect(http.calls).toHaveLength(0);
  });
});
