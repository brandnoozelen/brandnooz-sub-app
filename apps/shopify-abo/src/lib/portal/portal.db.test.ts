import { randomUUID } from "node:crypto";
import type { PlanTerms } from "@bnz-abo/core";
import {
  PAYMENT_UPDATE_JOB,
  and,
  createContract,
  createDb,
  eq,
  getContract,
  isNull,
  jobs,
  mails,
  runMigrations,
  saveShopToken,
  sql,
  withShop,
  type Database,
  type NewContract,
} from "@bnz-abo/db";
import { derivedKeyring } from "@bnz-abo/db/secret-box";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { AdminClient } from "../shopify/admin-api";
import { formToken } from "./form-token";
import { handlePortal } from "./portal";
import { signProxyParams } from "./proxy-signature";
import { PORTAL_SYNC_JOB, portalSyncPayload, runPortalSync } from "./shopify-sync";

/*
 * Abnahme A6: Kundenportal durch den App-Proxy – signierte Anfragen wie von Shopify, echte
 * Datenbank (abo_test, App-Rolle), Shopify-Antworten nachgebildet.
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
const SECRET = "test-secret";
const NOW = new Date("2027-05-02T10:00:00Z");
const NEXT = new Date("2027-05-21T04:00:00Z");
const domain = `portal-app-${run}.myshopify.com`;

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

/** Shopify-Vertrag mit Adresse und Rabatten; Aufrufe nach Operation */
function fakeAdmin() {
  const calls: { op: string; vars: Record<string, unknown> }[] = [];
  const discounts: string[] = [];
  const answer = (op: string, vars: Record<string, unknown>): unknown => {
    switch (op) {
      case "AboNextBilling":
        return { subscriptionContractSetNextBillingDate: { userErrors: [] } };
      case "AboContractDiscounts":
        return {
          subscriptionContract: { discounts: { nodes: discounts.map((title) => ({ title })) } },
        };
      case "AboPortalDraft":
        return {
          subscriptionContractUpdate: {
            draft: { id: "gid://shopify/SubscriptionDraft/1" },
            userErrors: [],
          },
        };
      case "AboPortalDiscount":
        discounts.push(String((vars.input as { title: string }).title));
        return { subscriptionDraftDiscountAdd: { userErrors: [] } };
      case "AboPortalAddress":
        return { subscriptionDraftUpdate: { userErrors: [] } };
      case "AboPortalCommit":
        return { subscriptionDraftCommit: { userErrors: [] } };
      case "AboContractAddress":
        return {
          subscriptionContract: {
            deliveryMethod: {
              __typename: "SubscriptionDeliveryMethodShipping",
              address: {
                firstName: "Erika",
                lastName: "Muster",
                company: null,
                address1: "Hauptstr. 1",
                address2: null,
                zip: "20095",
                city: "Hamburg",
                countryCodeV2: "DE",
              },
            },
          },
        };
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

const shopify = fakeAdmin();
let shopId = "";
let n = 0;

const deps = {
  db: app,
  secret: SECRET,
  admin: () => Promise.resolve(shopify.admin),
  now: () => NOW,
};

/** Anfrage, wie sie Shopify an /proxy/… weiterreicht (signiert) */
async function call(
  method: "GET" | "POST",
  path: string,
  opts: { query?: Record<string, string>; form?: Record<string, string>; customerId?: string } = {},
) {
  const q = new URLSearchParams({
    ...opts.query,
    shop: domain,
    logged_in_customer_id: opts.customerId ?? "",
    path_prefix: "/apps/abo",
    timestamp: String(Math.floor(NOW.getTime() / 1000)),
  });
  q.set("signature", signProxyParams(q, SECRET));
  const res = await handlePortal(
    new Request(`https://app.test/proxy/${path}?${q}`, {
      method,
      ...(opts.form
        ? {
            body: new URLSearchParams(opts.form).toString(),
            headers: { "Content-Type": "application/x-www-form-urlencoded" },
          }
        : {}),
    }),
    path ? path.split("/") : [],
    deps,
  );
  return {
    status: res.status,
    location: res.headers.get("Location"),
    type: res.headers.get("Content-Type"),
    text: await res.text(),
  };
}

const token = (key: string) => formToken(SECRET, domain, key, NOW);

async function newContract(over: Partial<NewContract> = {}) {
  n++;
  const email = `kunde${n}-${run}@example.com`;
  const r = await withShop(app, shopId, (tx) =>
    createContract(
      tx,
      shopId,
      {
        email,
        shopifyContractGid: `gid://shopify/SubscriptionContract/8${n}${run.replace(/\D/g, "")}`,
        shopifyCustomerGid: `gid://shopify/Customer/7${n}${run.replace(/\D/g, "")}`,
        planId: null,
        terms,
        billingProvider: "shopify",
        billingFrom: "2027-01-01",
        startedAt: new Date("2027-02-17T10:00:00Z"),
        nextBillingAt: NEXT,
        deliveries: 3,
        lines: [
          {
            variantGid: "gid://shopify/ProductVariant/1",
            title: "Genießer-Box",
            quantity: 1,
            basePrice: 1999,
          },
        ],
        actor: "system",
        ...over,
      },
      keyring,
    ),
  );
  const contract = (await withShop(app, shopId, (tx) => getContract(tx, r.id)))!;
  return {
    id: r.id,
    number: contract.number,
    email,
    customerId: contract.shopifyCustomerGid!.split("/").pop()!,
  };
}

/** Per Link anmelden, gibt die Sitzung zurück */
async function login(email: string) {
  const sent = await call("POST", "anmelden", { form: { _t: token("anon"), email } });
  expect(sent.text).toContain("Schau in dein Postfach");
  const [mail] = await withShop(app, shopId, (tx) =>
    tx
      .select()
      .from(mails)
      .where(and(isNull(mails.contractId), eq(mails.recipient, email)))
      .orderBy(sql`${mails.createdAt} desc`),
  );
  const res = await call("GET", "anmelden", { query: { t: String(mail!.data.token) } });
  expect(res.status).toBe(303);
  const session = new URL(res.location!, "https://shop.test").searchParams.get("s")!;
  expect(res.location).toBe(`/apps/abo?s=${session}`);
  return session;
}

async function portalJobs(contractId: string) {
  return withShop(app, shopId, (tx) =>
    tx
      .select()
      .from(jobs)
      .where(
        and(eq(jobs.type, PORTAL_SYNC_JOB), sql`${jobs.payload}->>'contractId' = ${contractId}`),
      )
      .orderBy(jobs.createdAt),
  );
}

beforeAll(async () => {
  await runMigrations(owner);
  shopId = await saveShopToken(app, { domain, accessToken: "t", scopes: "" }, keyring);
});

afterAll(async () => {
  await app.$client.end();
  await owner.$client.end();
});

describe("App-Proxy", () => {
  it("ohne gültige Signatur nichts; ohne Anmeldung die Anmeldeseite im Theme", async () => {
    const forged = await handlePortal(
      new Request(`https://app.test/proxy?shop=${domain}`),
      [],
      deps,
    );
    expect(forged.status).toBe(401);
    const res = await call("GET", "");
    expect(res.type).toBe("application/liquid; charset=utf-8");
    expect(res.text).toContain("Mit E-Mail-Link anmelden");
    expect(res.text).toContain('href="/apps/abo/kuendigungsbutton"');
  });

  it("Formulare ohne passendes Token werden abgewiesen", async () => {
    const c = await newContract();
    const session = await login(c.email);
    const res = await call("POST", "pausieren", {
      form: { _t: token("anon"), s: session, n: String(c.number) },
    });
    expect(res.text).toContain("zu lange offen");
    expect(await withShop(app, shopId, (tx) => getContract(tx, c.id))).toMatchObject({
      pausesInYear: 0,
    });
  });
});

describe("Anmeldung und Übersicht", () => {
  it("per Link: Übersicht mit Abo, nächster Box und Aktionen; Abmelden beendet die Sitzung", async () => {
    const c = await newContract();
    const session = await login(c.email);
    const list = await call("GET", "", { query: { s: session } });
    expect(list.text).toContain(`Abo ${c.number} · Monatlich`);
    expect(list.text).toContain("Genießer-Box");
    expect(list.text).toContain("21. Mai 2027");
    expect(list.text).toContain("Pausieren");
    expect(list.text).toContain(`/apps/abo/adresse?s=${session}&amp;n=${c.number}`);
    const out = await call("POST", "abmelden", {
      form: { _t: token(`session:${session}`), s: session },
    });
    expect(out.location).toBe("/apps/abo");
    expect((await call("GET", "", { query: { s: session } })).text).toContain(
      "Anmeldung ist abgelaufen",
    );
  });

  it("über das Shopify-Kundenkonto: nur die eigenen Abos", async () => {
    const mine = await newContract();
    const other = await newContract();
    const list = await call("GET", "", { customerId: mine.customerId });
    expect(list.text).toContain(`Abo ${mine.number} ·`);
    expect(list.text).not.toContain(`Abo ${other.number} ·`);
    const foreign = await call("POST", "pausieren", {
      customerId: mine.customerId,
      form: { _t: token(`customer:${mine.customerId}`), n: String(other.number) },
    });
    expect(foreign.text).toContain("gehört zu einem anderen Konto");
  });
});

describe("Pausieren", () => {
  it("verschiebt die nächste Box, Hinweis nach Weiterleitung, Termin in Shopify per Job", async () => {
    const c = await newContract();
    const key = `customer:${c.customerId}`;
    const res = await call("POST", "pausieren", {
      customerId: c.customerId,
      form: { _t: token(key), n: String(c.number) },
    });
    expect(res.status).toBe(303);
    const next = new URL(res.location!, "https://shop.test");
    const page = await call("GET", "", {
      customerId: c.customerId,
      query: Object.fromEntries(next.searchParams),
    });
    expect(page.text).toContain('role="status">Dein Abo');
    expect(page.text).toContain("21. Juni 2027");
    // gefälschter Hinweis wird nicht gezeigt
    const fake = await call("GET", "", {
      customerId: c.customerId,
      query: { m: "Gratis-Box!", ms: "x" },
    });
    expect(fake.text).not.toContain("Gratis-Box!");

    const [job] = await portalJobs(c.id);
    shopify.calls.length = 0;
    await withShop(app, shopId, (tx) =>
      runPortalSync(shopify.admin, tx, portalSyncPayload.parse(job!.payload)),
    );
    expect(shopify.calls).toEqual([
      {
        op: "AboNextBilling",
        vars: {
          id: expect.stringContaining("SubscriptionContract"),
          date: "2027-06-21T04:00:00.000Z",
        },
      },
    ]);
  });
});

describe("Kündigen im Portal", () => {
  it("Grund mit Angebot → Rabatt annehmen → Rabatt am Shopify-Vertrag (einmal)", async () => {
    const c = await newContract();
    const key = `customer:${c.customerId}`;
    const reasons = await call("GET", "kuendigen", {
      customerId: c.customerId,
      query: { n: String(c.number) },
    });
    expect(reasons.text).toContain(
      "Wenn du kündigst: Dein Abo endet sofort, es kommt keine weitere Lieferung.",
    );
    const offer = await call("POST", "kuendigen", {
      customerId: c.customerId,
      form: { _t: token(key), n: String(c.number), reason: "too_expensive", note: "" },
    });
    expect(offer.text).toContain("15 % Rabatt für dich");
    expect(offer.text).toContain("Jetzt kündigen");
    const accepted = await call("POST", "angebot", {
      customerId: c.customerId,
      form: { _t: token(key), n: String(c.number), reason: "too_expensive" },
    });
    expect(accepted.status).toBe(303);
    expect(await withShop(app, shopId, (tx) => getContract(tx, c.id))).toMatchObject({
      status: "active",
    });

    const [job] = await portalJobs(c.id);
    const payload = portalSyncPayload.parse(job!.payload);
    expect(payload).toMatchObject({ action: "discount", percent: 15, cycles: 3 });
    shopify.calls.length = 0;
    await withShop(app, shopId, (tx) => runPortalSync(shopify.admin, tx, payload));
    await withShop(app, shopId, (tx) => runPortalSync(shopify.admin, tx, payload));
    expect(shopify.ops()).toEqual([
      "AboContractDiscounts",
      "AboPortalDraft",
      "AboPortalDiscount",
      "AboPortalCommit",
      "AboContractDiscounts",
    ]);
    expect(shopify.calls[2]!.vars.input).toEqual({
      title: payload.action === "discount" ? payload.title : "",
      value: { percentage: 15 },
      recurringCycleLimit: 3,
      entitledLines: { all: true },
    });
  });

  it("ohne Grund: Bestätigung, dann Eingangsbestätigung mit Datum; Abo gekündigt", async () => {
    const c = await newContract({ terms: { ...terms, minDeliveries: 6 } });
    const key = `customer:${c.customerId}`;
    const confirm = await call("POST", "kuendigen", {
      customerId: c.customerId,
      form: { _t: token(key), n: String(c.number), note: "" },
    });
    expect(confirm.text).toContain(
      "Dein Abo endet nach der 6. Lieferung – bis dahin kommen noch 3 Lieferungen wie gewohnt.",
    );
    const done = await call("POST", "kuendigen", {
      customerId: c.customerId,
      form: { _t: token(key), n: String(c.number), step: "confirm", reason: "", note: "" },
    });
    expect(done.text).toContain("Eingegangen am 2. Mai 2027 um 12:00 Uhr");
    expect(done.text).toContain("endet nach der 6. Lieferung");
    expect(await withShop(app, shopId, (tx) => getContract(tx, c.id))).toMatchObject({
      status: "cancelled",
      endsAfterDelivery: 6,
    });
  });
});

describe("Kündigungsbutton (§ 312k BGB)", () => {
  it("ohne Anmeldung, zwei Schritte, Eingaben sicher maskiert", async () => {
    const c = await newContract();
    const page = await call("GET", "kuendigungsbutton");
    expect(page.text).toContain("Verträge hier kündigen");
    const form = {
      _t: token("anon"),
      name: "Erika {{ shop.name }} Muster",
      email: c.email,
      contract: `Abo ${c.number}`,
      kind: "ordinary",
      reason: "",
      when: "next",
      date: "",
    };
    const missing = await call("POST", "kuendigungsbutton", {
      form: { ...form, kind: "extraordinary" },
    });
    expect(missing.text).toContain("Bitte den wichtigen Grund angeben.");
    const confirm = await call("POST", "kuendigungsbutton", { form });
    expect(confirm.text).toContain("Jetzt kündigen");
    expect(confirm.text).toContain("Erika &#123;&#123; shop.name &#125;&#125; Muster");
    expect(confirm.text).not.toContain("{{");
    expect(await withShop(app, shopId, (tx) => getContract(tx, c.id))).toMatchObject({
      status: "active",
    });
    const done = await call("POST", "kuendigungsbutton", { form: { ...form, step: "confirm" } });
    expect(done.text).toContain("Kündigung eingegangen");
    expect(done.text).toContain("Es kommt keine weitere Lieferung");
    expect(await withShop(app, shopId, (tx) => getContract(tx, c.id))).toMatchObject({
      status: "ended",
    });
  });
});

describe("Adresse und Zahlungsart", () => {
  it("Adresse aus Shopify, Prüfung, Speichern über den Entwurf", async () => {
    const c = await newContract();
    const key = `customer:${c.customerId}`;
    const form = await call("GET", "adresse", {
      customerId: c.customerId,
      query: { n: String(c.number) },
    });
    expect(form.text).toContain('value="Hauptstr. 1"');
    const address = {
      _t: token(key),
      n: String(c.number),
      firstName: "Erika",
      lastName: "Muster",
      company: "",
      address1: "Neue Str. 5",
      address2: "",
      zip: "1234",
      city: "Berlin",
      countryCode: "DE",
    };
    const wrong = await call("POST", "adresse", { customerId: c.customerId, form: address });
    expect(wrong.text).toContain("Die Postleitzahl hat in Deutschland 5 Ziffern.");
    shopify.calls.length = 0;
    const saved = await call("POST", "adresse", {
      customerId: c.customerId,
      form: { ...address, zip: "10115" },
    });
    expect(saved.status).toBe(303);
    expect(shopify.ops()).toEqual(["AboPortalDraft", "AboPortalAddress", "AboPortalCommit"]);
    expect(shopify.calls[1]!.vars.input).toMatchObject({
      deliveryMethod: {
        shipping: { address: { address1: "Neue Str. 5", zip: "10115", countryCode: "DE" } },
      },
    });
  });

  it("Zahlungsart (Weg A): Shopify schickt die Update-Mail per Job", async () => {
    const c = await newContract();
    const res = await call("POST", "zahlungsart", {
      customerId: c.customerId,
      form: { _t: token(`customer:${c.customerId}`), n: String(c.number) },
    });
    expect(res.status).toBe(303);
    const queued = await withShop(app, shopId, (tx) =>
      tx
        .select()
        .from(jobs)
        .where(
          and(eq(jobs.type, PAYMENT_UPDATE_JOB), sql`${jobs.payload}->>'contractId' = ${c.id}`),
        ),
    );
    expect(queued).toHaveLength(1);
  });
});
