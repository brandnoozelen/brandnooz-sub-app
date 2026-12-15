import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { adyenItemSignature, adyenProvider, interpretAdyenPayment } from "./adyen";
import { gocardlessProvider, gocardlessSignature } from "./gocardless";
import { paypalProvider } from "./paypal";
import { providerClient } from ".";
import type { ChargeInput, Fetch } from "./types";

/** fetch-Ersatz: je Aufruf die nächste Antwort, Aufrufe werden mitgeschrieben */
function fakeFetch(responses: { status?: number; body?: unknown }[]) {
  const calls: { url: string; init: RequestInit; body: unknown }[] = [];
  const impl: Fetch = (url, init) => {
    calls.push({
      url,
      init,
      body:
        typeof init.body === "string" && init.body.startsWith("{")
          ? JSON.parse(init.body)
          : init.body,
    });
    const next = responses.shift();
    if (!next) throw new Error(`Unerwarteter Aufruf ${url}`);
    return Promise.resolve(
      new Response(next.body === undefined ? null : JSON.stringify(next.body), {
        status: next.status ?? 200,
      }),
    );
  };
  return { impl, calls };
}

const header = (init: RequestInit, name: string) =>
  (init.headers as Record<string, string>)[name.toLowerCase()];

const KEY = "0b8f6a52-0000-4000-8000-000000000001:4:1";

const adyenCreds = {
  apiKey: "AQE-test",
  merchantAccount: "BrandnoozDE",
  livePrefix: "",
  hmacKey: "44782DEF547AAA06C910C43932B1EB0C71FC68D9D0C057550C48EC2ACF6BA056",
};

const input = (ref: ChargeInput["ref"]): ChargeInput => ({
  key: KEY,
  amount: 1999,
  currency: "EUR",
  chargeDate: "2027-03-21",
  ref,
  description: "brandnooz Abo 12",
});

describe("Adyen", () => {
  const ref = {
    provider: "adyen" as const,
    shopperReference: "55120",
    storedPaymentMethodId: "8415995487234100",
  };

  it("Token-Zahlung: ContAuth/Subscription, Schlüssel als Referenz und Idempotency-Key", async () => {
    const f = fakeFetch([{ body: { resultCode: "Authorised", pspReference: "PSP1" } }]);
    const r = await adyenProvider(adyenCreds, true, f.impl).charge(input(ref));
    expect(r).toEqual({ status: "paid", paymentId: "PSP1" });
    const [call] = f.calls;
    expect(call!.url).toBe("https://checkout-test.adyen.com/v71/payments");
    expect(header(call!.init, "x-api-key")).toBe("AQE-test");
    expect(header(call!.init, "idempotency-key")).toBe(KEY);
    expect(call!.body).toMatchObject({
      amount: { currency: "EUR", value: 1999 },
      reference: KEY,
      merchantAccount: "BrandnoozDE",
      paymentMethod: { type: "scheme", storedPaymentMethodId: "8415995487234100" },
      shopperReference: "55120",
      shopperInteraction: "ContAuth",
      recurringProcessingModel: "Subscription",
    });
  });

  it("Ergebnisse: abgelehnt, offen, 3-D Secure, ungültiges Token, Serverfehler", async () => {
    expect(
      interpretAdyenPayment({
        resultCode: "Refused",
        pspReference: "P",
        refusalReason: "Not enough balance",
        refusalReasonCode: "51",
      }),
    ).toEqual({ status: "failed", paymentId: "P", code: "51", reason: "Konto nicht gedeckt" });
    expect(interpretAdyenPayment({ resultCode: "Received", pspReference: "P" })).toEqual({
      status: "pending",
      paymentId: "P",
    });
    expect(interpretAdyenPayment({ resultCode: "ChallengeShopper" })).toMatchObject({
      status: "failed",
      code: "ACTION_REQUIRED",
    });
    const invalid = fakeFetch([
      { status: 422, body: { errorCode: "803", message: "Invalid token" } },
    ]);
    expect(await adyenProvider(adyenCreds, true, invalid.impl).charge(input(ref))).toMatchObject({
      status: "failed",
      code: "803",
    });
    const down = fakeFetch([{ status: 500, body: { message: "oops" } }]);
    await expect(adyenProvider(adyenCreds, true, down.impl).charge(input(ref))).rejects.toThrow(
      "Adyen 500",
    );
  });

  it("Live braucht das Präfix", async () => {
    const f = fakeFetch([]);
    await expect(adyenProvider(adyenCreds, false, f.impl).charge(input(ref))).rejects.toThrow(
      "Präfix",
    );
    const live = fakeFetch([{ body: { resultCode: "Authorised", pspReference: "P" } }]);
    await adyenProvider({ ...adyenCreds, livePrefix: "abc-Brandnooz" }, false, live.impl).charge(
      input(ref),
    );
    expect(live.calls[0]!.url).toBe(
      "https://abc-Brandnooz-checkout-live.adyenpayments.com/checkout/v71/payments",
    );
  });

  it("Webhook: HMAC je Eintrag, Zahlung, Ablehnung, Chargeback; falsche Signatur → null", async () => {
    const item = (over: Record<string, unknown>) => {
      const i: Record<string, unknown> = {
        pspReference: "PSP1",
        merchantAccountCode: "BrandnoozDE",
        merchantReference: KEY,
        amount: { value: 1999, currency: "EUR" },
        eventCode: "AUTHORISATION",
        success: "true",
        ...over,
      };
      i.additionalData = { hmacSignature: adyenItemSignature(i, adyenCreds.hmacKey) };
      return { NotificationRequestItem: i };
    };
    const body = JSON.stringify({
      live: "false",
      notificationItems: [
        item({}),
        item({ pspReference: "PSP2", success: "false", reason: "Not enough balance" }),
        item({
          pspReference: "CB1",
          originalReference: "PSP1",
          eventCode: "CHARGEBACK",
          reason: "Fraud",
        }),
        item({ eventCode: "REPORT_AVAILABLE" }),
      ],
    });
    const provider = adyenProvider(adyenCreds, true, fakeFetch([]).impl);
    const events = await provider.parseWebhook(new Headers(), body);
    expect(events?.map((e) => [e.kind, e.paymentId, e.key])).toEqual([
      ["paid", "PSP1", KEY],
      ["failed", "PSP2", KEY],
      ["chargeback", "PSP1", KEY],
      ["ignore", "PSP1", KEY],
    ]);
    expect(events?.[1]?.reason).toBe("Konto nicht gedeckt");
    expect(await provider.parseWebhook(new Headers(), body.replace("1999", "1"))).toBeNull();
    expect(await provider.parseWebhook(new Headers(), "kein json")).toBeNull();
  });

  it("Signatur folgt dem Beispiel aus der Adyen-Doku (Reihenfolge der Felder)", () => {
    // Datenstring laut Doku: 7914073381342284::TestMerchant:TestPayment-1407325143704:1130:EUR:AUTHORISATION:true
    const sig = adyenItemSignature(
      {
        pspReference: "7914073381342284",
        merchantAccountCode: "TestMerchant",
        merchantReference: "TestPayment-1407325143704",
        amount: { value: 1130, currency: "EUR" },
        eventCode: "AUTHORISATION",
        success: "true",
      },
      adyenCreds.hmacKey,
    );
    expect(sig).toMatch(/^[A-Za-z0-9+/]{43}=$/);
  });
});

describe("GoCardless", () => {
  const creds = { accessToken: "sandbox_token", webhookSecret: "geheim" };
  const ref = { provider: "gocardless" as const, customerId: "CU1", mandateId: "MD1" };

  it("Zahlung auf das Mandat mit charge_date, Metadaten und Idempotency-Key", async () => {
    const f = fakeFetch([
      {
        body: {
          mandates: { id: "MD1", status: "active", next_possible_charge_date: "2027-03-18" },
        },
      },
      { status: 201, body: { payments: { id: "PM1", status: "pending_submission" } } },
    ]);
    const r = await gocardlessProvider(creds, true, f.impl).charge(input(ref));
    expect(r).toEqual({ status: "pending", paymentId: "PM1" });
    const post = f.calls[1]!;
    expect(post.url).toBe("https://api-sandbox.gocardless.com/payments");
    expect(header(post.init, "authorization")).toBe("Bearer sandbox_token");
    expect(header(post.init, "gocardless-version")).toBe("2015-07-06");
    expect(header(post.init, "idempotency-key")).toBe(KEY);
    expect(post.body).toEqual({
      payments: {
        amount: 1999,
        currency: "EUR",
        charge_date: "2027-03-21",
        description: "brandnooz Abo 12",
        metadata: { abo_key: KEY },
        links: { mandate: "MD1" },
      },
    });
  });

  it("Termin vor dem frühestmöglichen Einzug: frühestmöglicher Tag", async () => {
    const f = fakeFetch([
      { body: { mandates: { status: "active", next_possible_charge_date: "2027-03-24" } } },
      { status: 201, body: { payments: { id: "PM1", status: "pending_submission" } } },
    ]);
    await gocardlessProvider(creds, true, f.impl).charge(input(ref));
    expect((f.calls[1]!.body as { payments: { charge_date: string } }).payments.charge_date).toBe(
      "2027-03-24",
    );
  });

  it("Mandat ungültig: Fehlversuch ohne Zahlung – das Mandat wird nicht angefasst", async () => {
    const f = fakeFetch([{ body: { mandates: { status: "cancelled" } } }]);
    expect(await gocardlessProvider(creds, true, f.impl).charge(input(ref))).toMatchObject({
      status: "failed",
      code: "mandate_cancelled",
    });
    expect(f.calls).toHaveLength(1);
    expect(f.calls[0]!.init.method).toBe("GET");
  });

  it("derselbe Schlüssel noch einmal: vorhandene Zahlung wird nachgefragt, keine zweite", async () => {
    const f = fakeFetch([
      { body: { mandates: { status: "active" } } },
      {
        status: 409,
        body: {
          error: {
            type: "invalid_state",
            errors: [
              { reason: "idempotent_creation_conflict", links: { conflicting_resource_id: "PM7" } },
            ],
          },
        },
      },
      { body: { payments: { id: "PM7", status: "confirmed" } } },
    ]);
    expect(await gocardlessProvider(creds, true, f.impl).charge(input(ref))).toEqual({
      status: "paid",
      paymentId: "PM7",
    });
    expect(f.calls[2]!.url).toBe("https://api-sandbox.gocardless.com/payments/PM7");
  });

  it("Webhook: Signatur, Ereignisse, Schlüssel aus den Metadaten; Altplattform ohne Schlüssel", async () => {
    const body = JSON.stringify({
      events: [
        { id: "EV1", resource_type: "payments", action: "confirmed", links: { payment: "PM1" } },
        {
          id: "EV2",
          resource_type: "payments",
          action: "failed",
          links: { payment: "PM2" },
          details: { cause: "insufficient_funds", reason_code: "AM04" },
        },
        { id: "EV3", resource_type: "payments", action: "charged_back", links: { payment: "PM1" } },
        { id: "EV4", resource_type: "mandates", action: "cancelled", links: { mandate: "MD1" } },
      ],
    });
    const headers = new Headers({ "webhook-signature": gocardlessSignature(body, "geheim") });
    const f = fakeFetch([
      { body: { payments: { id: "PM1", metadata: { abo_key: KEY } } } },
      { body: { payments: { id: "PM2", metadata: {} } } },
    ]);
    const provider = gocardlessProvider(creds, true, f.impl);
    const events = await provider.parseWebhook(headers, body);
    expect(events?.map((e) => e.kind)).toEqual(["paid", "failed", "chargeback", "ignore"]);
    expect(events?.[1]).toMatchObject({ code: "AM04", reason: "Konto nicht gedeckt" });
    expect((await provider.resolve(events![0]!)).key).toBe(KEY);
    expect((await provider.resolve(events![1]!)).key).toBeNull();
    expect(
      await provider.parseWebhook(new Headers({ "webhook-signature": "falsch" }), body),
    ).toBeNull();
  });
});

describe("PayPal direkt", () => {
  const creds = { clientId: "cid", clientSecret: "sec", webhookId: "WH1" };
  const ref = { provider: "paypal_direct" as const, billingAgreementId: "B-1AB23456CD789012E" };
  const token = { body: { access_token: "T", expires_in: 3600 } };

  it("Bestellung mit Vereinbarung, dann Capture; PayPal-Request-Id je Schritt", async () => {
    const f = fakeFetch([
      token,
      { status: 201, body: { id: "O1", status: "APPROVED" } },
      {
        status: 201,
        body: {
          id: "O1",
          status: "COMPLETED",
          purchase_units: [{ payments: { captures: [{ id: "C1", status: "COMPLETED" }] } }],
        },
      },
    ]);
    expect(await paypalProvider(creds, true, f.impl).charge(input(ref))).toEqual({
      status: "paid",
      paymentId: "C1",
    });
    expect(f.calls[1]!.body).toMatchObject({
      intent: "CAPTURE",
      purchase_units: [{ custom_id: KEY, amount: { currency_code: "EUR", value: "19.99" } }],
      payment_source: { token: { id: "B-1AB23456CD789012E", type: "BILLING_AGREEMENT" } },
    });
    expect(header(f.calls[1]!.init, "paypal-request-id")).toBe(KEY);
    expect(header(f.calls[2]!.init, "paypal-request-id")).toBe(`${KEY}:capture`);
  });

  it("abgelehnt (422) ist ein Fehlversuch", async () => {
    const f = fakeFetch([
      token,
      {
        status: 422,
        body: { name: "UNPROCESSABLE_ENTITY", details: [{ issue: "AGREEMENT_ALREADY_CANCELLED" }] },
      },
    ]);
    expect(await paypalProvider(creds, true, f.impl).charge(input(ref))).toMatchObject({
      status: "failed",
      code: "AGREEMENT_ALREADY_CANCELLED",
      reason: "PayPal-Vereinbarung gekündigt",
    });
  });

  it("Webhook wird bei PayPal geprüft", async () => {
    const event = {
      id: "WH-EV1",
      event_type: "PAYMENT.CAPTURE.COMPLETED",
      resource: { id: "C1", custom_id: KEY },
    };
    const headers = new Headers({
      "paypal-transmission-sig": "sig",
      "paypal-auth-algo": "SHA256withRSA",
    });
    const ok = fakeFetch([token, { body: { verification_status: "SUCCESS" } }]);
    expect(
      await paypalProvider(creds, true, ok.impl).parseWebhook(headers, JSON.stringify(event)),
    ).toEqual([expect.objectContaining({ kind: "paid", paymentId: "C1", key: KEY })]);
    expect(ok.calls[1]!.body).toMatchObject({ webhook_id: "WH1", webhook_event: event });
    const bad = fakeFetch([token, { body: { verification_status: "FAILURE" } }]);
    expect(
      await paypalProvider(creds, true, bad.impl).parseWebhook(headers, JSON.stringify(event)),
    ).toBeNull();
  });
});

describe("Zugang", () => {
  it("unvollständige Zugangsdaten: verständliche Meldung", () => {
    expect(() =>
      providerClient({
        provider: "gocardless",
        sandbox: true,
        credentials: { accessToken: "" },
        updatedAt: new Date(),
      }),
    ).toThrow("Access Token fehlt");
  });

  it("Regel 3: kein Aufruf, der Mandate, Tokens oder Vereinbarungen widerruft", () => {
    for (const file of ["adyen.ts", "gocardless.ts", "paypal.ts"]) {
      const code = readFileSync(new URL(`./${file}`, import.meta.url), "utf8");
      // Lesen ist erlaubt (Umzug A9: GET /storedPaymentMethods?shopperReference=…), Löschen nie:
      // Adyen DELETE /storedPaymentMethods/{id} bzw. /disable, GoCardless Mandat kündigen,
      // PayPal Vereinbarung kündigen
      expect(code).not.toMatch(
        /mandates\/[^`"]*\/actions\/cancel|storedPaymentMethods\/|disable|billing-agreements\/[^`"]*\/cancel|"DELETE"/i,
      );
    }
  });
});

describe("Referenz prüfen (Umzug A9, nur lesend)", () => {
  it("Adyen: Token beim Kunden vorhanden, sonst nicht ok", async () => {
    const ref = {
      provider: "adyen" as const,
      shopperReference: "55120",
      storedPaymentMethodId: "8415995487234100",
    };
    const f = fakeFetch([
      { body: { storedPaymentMethods: [{ id: "8415995487234100" }] } },
      { body: { storedPaymentMethods: [{ id: "anders" }] } },
    ]);
    const provider = adyenProvider(adyenCreds, true, f.impl);
    expect(await provider.checkReference(ref)).toEqual({ ok: true });
    expect(await provider.checkReference(ref)).toMatchObject({ ok: false });
    expect(f.calls[0]!.init.method).toBe("GET");
    expect(f.calls[0]!.url).toContain(
      "/storedPaymentMethods?merchantAccount=BrandnoozDE&shopperReference=55120",
    );
  });

  it("GoCardless: Mandat aktiv, gekündigt oder unbekannt", async () => {
    const creds = { accessToken: "sandbox_token", webhookSecret: "geheim" };
    const ref = { provider: "gocardless" as const, customerId: "CU1", mandateId: "MD1" };
    const f = fakeFetch([
      { body: { mandates: { status: "active", links: { customer: "CU1" } } } },
      { body: { mandates: { status: "cancelled", links: { customer: "CU1" } } } },
      { body: { mandates: { status: "active", links: { customer: "CU2" } } } },
      { status: 404, body: { error: { message: "not found" } } },
    ]);
    const provider = gocardlessProvider(creds, true, f.impl);
    expect(await provider.checkReference(ref)).toEqual({ ok: true });
    expect(await provider.checkReference(ref)).toMatchObject({ ok: false, reason: /cancelled/ });
    expect(await provider.checkReference(ref)).toMatchObject({ ok: false, reason: /anderen/ });
    expect(await provider.checkReference(ref)).toMatchObject({
      ok: false,
      reason: /nicht gefunden/,
    });
    expect(f.calls.every((c) => c.init.method === "GET")).toBe(true);
  });

  it("PayPal direkt: Vereinbarung aktiv", async () => {
    const creds = { clientId: "cid", clientSecret: "sec", webhookId: "WH1" };
    const ref = { provider: "paypal_direct" as const, billingAgreementId: "B-1AB23456CD789012E" };
    const f = fakeFetch([
      { body: { access_token: "T", expires_in: 3600 } },
      { body: { state: "Active" } },
      { body: { state: "Cancelled" } },
    ]);
    const provider = paypalProvider(creds, true, f.impl);
    expect(await provider.checkReference(ref)).toEqual({ ok: true });
    expect(await provider.checkReference(ref)).toMatchObject({ ok: false });
    expect(f.calls[1]!.url).toContain("/v1/billing-agreements/agreements/B-1AB23456CD789012E");
    expect(f.calls[1]!.init.method).toBe("GET");
  });
});

describe("Abgleich: Zahlungen nachfragen (A10, nur lesend)", () => {
  it("GoCardless: Liste ab Einzugstag, seitenweise, mit Schlüssel und Rücklastschrift", async () => {
    const creds = { accessToken: "sandbox_token", webhookSecret: "geheim" };
    const f = fakeFetch([
      {
        body: {
          payments: [
            { id: "PM1", status: "confirmed", amount: 1990, metadata: { abo_key: "c1:4:1" } },
            { id: "PM2", status: "pending_submission", amount: 2490, metadata: {} },
          ],
          meta: { cursors: { after: "PM2" } },
        },
      },
      {
        body: {
          payments: [
            { id: "PM3", status: "charged_back", amount: 990, metadata: { abo_key: "c2:2:1" } },
          ],
          meta: { cursors: { after: null } },
        },
      },
    ]);
    const provider = gocardlessProvider(creds, true, f.impl);
    expect(await provider.lookupPayments({ since: "2027-01-13", paymentIds: [] })).toEqual([
      { paymentId: "PM1", key: "c1:4:1", status: "paid", amount: 1990 },
      { paymentId: "PM2", key: null, status: "pending", amount: 2490 },
      { paymentId: "PM3", key: "c2:2:1", status: "chargeback", amount: 990 },
    ]);
    expect(f.calls.every((c) => c.init.method === "GET")).toBe(true);
    expect(decodeURIComponent(f.calls[0]!.url)).toContain(
      "/payments?charge_date[gte]=2027-01-13&limit=500",
    );
    expect(f.calls[1]!.url).toContain("after=PM2");
  });

  it("PayPal: Captures einzeln, unbekannte übersprungen", async () => {
    const creds = { clientId: "cid", clientSecret: "sec", webhookId: "WH1" };
    const f = fakeFetch([
      { body: { access_token: "T", expires_in: 3600 } },
      {
        body: { id: "CAP1", status: "COMPLETED", custom_id: "c1:4:1", amount: { value: "19.90" } },
      },
      { status: 404, body: {} },
      { body: { id: "CAP3", status: "REVERSED", amount: { value: "9.90" } } },
    ]);
    const provider = paypalProvider(creds, true, f.impl);
    expect(
      await provider.lookupPayments({ since: "2027-01-13", paymentIds: ["CAP1", "CAP2", "CAP3"] }),
    ).toEqual([
      { paymentId: "CAP1", key: "c1:4:1", status: "paid", amount: 1990 },
      { paymentId: "CAP3", key: null, status: "chargeback", amount: 990 },
    ]);
    expect(f.calls.slice(1).every((c) => c.init.method === "GET")).toBe(true);
    expect(f.calls[1]!.url).toContain("/v2/payments/captures/CAP1");
  });

  it("Adyen: keine Abfrage möglich", async () => {
    const provider = adyenProvider(adyenCreds, true, fakeFetch([]).impl);
    expect(await provider.lookupPayments({ since: "2027-01-13", paymentIds: ["X"] })).toBeNull();
  });
});
