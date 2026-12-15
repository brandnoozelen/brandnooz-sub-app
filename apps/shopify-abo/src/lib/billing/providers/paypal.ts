import type { ProviderPayment } from "@bnz-abo/core";
import type { PayPalCredentials } from "./credentials";
import {
  MAX_SINGLE_LOOKUPS,
  ProviderError,
  readJson,
  type ChargeInput,
  type ChargeResult,
  type Fetch,
  type PaymentEvent,
  type Provider,
} from "./types";

/*
 * PayPal direkt (Weg B, nur Rückfall – Konzept §2): Normalerweise bucht Shopify PayPal ab (Weg A,
 * Vereinbarung per customerPaymentMethodPaypalBillingAgreementCreate übernommen). Lehnt Shopify
 * eine Vereinbarung ab, bucht die App sie über die Orders-API v2 ab: Bestellung mit
 * payment_source.token (BILLING_AGREEMENT), dann Capture. PayPal-Request-Id = Schlüssel des
 * Versuchs. In der Sandbox noch zu prüfen: Abbuchung einer bestehenden Vereinbarung (B-…) über
 * Orders v2 – laut Doku-Abruf vom 15.12.2026 nicht bestätigt, sonst NVP DoReferenceTransaction.
 */

export const paypalBaseUrl = (sandbox: boolean) =>
  sandbox ? "https://api-m.sandbox.paypal.com" : "https://api-m.paypal.com";

const ISSUES: Record<string, string> = {
  INSTRUMENT_DECLINED: "Zahlungsquelle abgelehnt",
  AGREEMENT_ALREADY_CANCELLED: "PayPal-Vereinbarung gekündigt",
  PAYER_ACCOUNT_RESTRICTED: "PayPal-Konto eingeschränkt",
  PAYER_CANNOT_PAY: "Kunde kann mit PayPal nicht zahlen",
  TRANSACTION_REFUSED: "Zahlung abgelehnt",
  INSUFFICIENT_FUNDS: "Konto nicht gedeckt",
};

interface Capture {
  id?: string;
  status?: string;
  status_details?: { reason?: string };
}

/** Capture deuten */
export function interpretPayPalCapture(capture: Capture | undefined): ChargeResult {
  const id = capture?.id ?? null;
  switch (capture?.status) {
    case "COMPLETED":
      return id ? { status: "paid", paymentId: id } : { status: "pending", paymentId: null };
    case "DECLINED":
    case "FAILED":
      return {
        status: "failed",
        paymentId: id,
        code: capture.status,
        reason: `PayPal: ${capture.status_details?.reason ?? "abgelehnt"}`,
      };
    default:
      return { status: "pending", paymentId: id };
  }
}

/** Capture für den Abgleich (A10) */
export function paypalPayment(
  capture: Capture & { custom_id?: string; amount?: { value?: string } },
): ProviderPayment {
  const value = Number(capture.amount?.value);
  const status: ProviderPayment["status"] =
    capture.status === "REVERSED"
      ? "chargeback"
      : capture.status === "COMPLETED" ||
          capture.status === "REFUNDED" ||
          capture.status === "PARTIALLY_REFUNDED"
        ? "paid"
        : capture.status === "DECLINED" || capture.status === "FAILED"
          ? "failed"
          : "pending";
  return {
    paymentId: capture.id ?? "",
    key: capture.custom_id ?? null,
    status,
    amount: Number.isFinite(value) ? Math.round(value * 100) : null,
  };
}

type Order = {
  id?: string;
  status?: string;
  purchase_units?: { payments?: { captures?: Capture[] } }[];
};

const firstCapture = (order: Order) => order.purchase_units?.[0]?.payments?.captures?.[0];

export function paypalEvent(e: {
  id?: string;
  event_type?: string;
  resource?: { id?: string; custom_id?: string; status_details?: { reason?: string } };
}): PaymentEvent {
  const type = e.event_type ?? "";
  const base = {
    id: e.id ?? "?",
    type,
    paymentId: e.resource?.id ?? null,
    key: e.resource?.custom_id ?? null,
    code: e.resource?.status_details?.reason ?? null,
    reason: "",
  };
  switch (type) {
    case "PAYMENT.CAPTURE.COMPLETED":
      return { ...base, kind: "paid" };
    case "PAYMENT.CAPTURE.DENIED":
      return { ...base, kind: "failed", reason: "PayPal: Zahlung abgelehnt" };
    case "PAYMENT.CAPTURE.REVERSED":
      return { ...base, kind: "chargeback", reason: "PayPal: Zahlung zurückgebucht" };
    default:
      return { ...base, kind: "ignore" };
  }
}

export function paypalProvider(
  credentials: PayPalCredentials,
  sandbox: boolean,
  fetchImpl: Fetch = fetch,
): Provider {
  const base = paypalBaseUrl(sandbox);
  let token: { value: string; until: number } | null = null;

  const accessToken = async () => {
    if (token && token.until > Date.now()) return token.value;
    const response = await fetchImpl(`${base}/v1/oauth2/token`, {
      method: "POST",
      headers: {
        authorization: `Basic ${Buffer.from(`${credentials.clientId}:${credentials.clientSecret}`).toString("base64")}`,
        "content-type": "application/x-www-form-urlencoded",
      },
      body: "grant_type=client_credentials",
    });
    const body = await readJson(response);
    if (!response.ok || typeof body.access_token !== "string")
      throw new ProviderError("PayPal: Client-ID oder Secret ungültig", response.status);
    const seconds = typeof body.expires_in === "number" ? body.expires_in : 300;
    token = { value: body.access_token, until: Date.now() + (seconds - 60) * 1000 };
    return token.value;
  };

  const call = async (path: string, body: unknown, requestId?: string) => {
    const response = await fetchImpl(`${base}${path}`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${await accessToken()}`,
        "content-type": "application/json",
        prefer: "return=representation",
        ...(requestId ? { "paypal-request-id": requestId } : {}),
      },
      body: JSON.stringify(body),
    });
    return { response, body: await readJson(response) };
  };

  const declined = (body: Record<string, unknown>): ChargeResult => {
    const issue = (body.details as { issue?: string; description?: string }[] | undefined)?.[0];
    const code = issue?.issue ?? (typeof body.name === "string" ? body.name : null);
    return {
      status: "failed",
      paymentId: null,
      code,
      reason: (code && ISSUES[code]) ?? `PayPal: ${issue?.description ?? "abgelehnt"}`,
    };
  };

  return {
    async charge(input: ChargeInput): Promise<ChargeResult> {
      if (input.ref.provider !== "paypal_direct")
        throw new ProviderError("Zahlungsreferenz ist nicht PayPal");
      const created = await call(
        "/v2/checkout/orders",
        {
          intent: "CAPTURE",
          purchase_units: [
            {
              reference_id: input.key,
              custom_id: input.key,
              description: input.description.slice(0, 127),
              amount: { currency_code: input.currency, value: (input.amount / 100).toFixed(2) },
            },
          ],
          payment_source: {
            token: { id: input.ref.billingAgreementId, type: "BILLING_AGREEMENT" },
          },
        },
        input.key,
      );
      if (created.response.status === 422) return declined(created.body);
      if (!created.response.ok)
        throw new ProviderError(
          `PayPal ${created.response.status}: Bestellung nicht angelegt`,
          created.response.status,
        );
      const order = created.body as Order;
      if (order.status === "COMPLETED") return interpretPayPalCapture(firstCapture(order));
      if (!order.id) throw new ProviderError("PayPal: Bestellung ohne ID");
      const captured = await call(
        `/v2/checkout/orders/${encodeURIComponent(order.id)}/capture`,
        {},
        `${input.key}:capture`,
      );
      if (captured.response.status === 422) return declined(captured.body);
      if (!captured.response.ok)
        throw new ProviderError(
          `PayPal ${captured.response.status}: Capture fehlgeschlagen`,
          captured.response.status,
        );
      return interpretPayPalCapture(firstCapture(captured.body as Order));
    },

    async parseWebhook(headers: Headers, rawBody: string): Promise<PaymentEvent[] | null> {
      let event: Parameters<typeof paypalEvent>[0];
      try {
        event = JSON.parse(rawBody) as typeof event;
      } catch {
        return null;
      }
      const h = (name: string) => headers.get(name) ?? "";
      if (!h("paypal-transmission-sig")) return null;
      // Prüfung durch PayPal selbst (Zertifikat, CRC32 des Bodys, Webhook-ID)
      const { response, body } = await call("/v1/notifications/verify-webhook-signature", {
        auth_algo: h("paypal-auth-algo"),
        cert_url: h("paypal-cert-url"),
        transmission_id: h("paypal-transmission-id"),
        transmission_sig: h("paypal-transmission-sig"),
        transmission_time: h("paypal-transmission-time"),
        webhook_id: credentials.webhookId,
        webhook_event: event,
      });
      if (!response.ok)
        throw new ProviderError(`PayPal-Prüfung ${response.status}`, response.status);
      return body.verification_status === "SUCCESS" ? [paypalEvent(event)] : null;
    },

    resolve: (event) => Promise.resolve(event),

    async refund({ paymentId, amount, currency, key }) {
      const { response, body } = await call(
        `/v2/payments/captures/${encodeURIComponent(paymentId)}/refund`,
        { amount: { currency_code: currency, value: (amount / 100).toFixed(2) } },
        key,
      );
      if (!response.ok || typeof body.id !== "string")
        throw new ProviderError(`PayPal-Erstattung ${response.status}`, response.status);
      return { refundId: body.id };
    },

    async lookupPayments({ paymentIds }) {
      // Keine Liste ohne Transaction-Search-Freigabe: die Captures der App einzeln nachfragen
      const out: ProviderPayment[] = [];
      for (const id of paymentIds.slice(0, MAX_SINGLE_LOOKUPS)) {
        const response = await fetchImpl(`${base}/v2/payments/captures/${encodeURIComponent(id)}`, {
          method: "GET",
          headers: { authorization: `Bearer ${await accessToken()}` },
        });
        if (response.status === 404) continue; // fehlt → „nicht gefunden“ im Abgleich
        const body = await readJson(response);
        if (!response.ok)
          throw new ProviderError(
            `PayPal ${response.status}: Zahlung nicht lesbar`,
            response.status,
          );
        out.push(
          paypalPayment(body as Capture & { custom_id?: string; amount?: { value?: string } }),
        );
      }
      return out;
    },

    async checkReference(ref) {
      if (ref.provider !== "paypal_direct")
        return { ok: false, reason: "Referenz ist nicht PayPal" };
      const response = await fetchImpl(
        `${base}/v1/billing-agreements/agreements/${encodeURIComponent(ref.billingAgreementId)}`,
        { method: "GET", headers: { authorization: `Bearer ${await accessToken()}` } },
      );
      const body = await readJson(response);
      if (response.status === 404)
        return { ok: false, reason: "PayPal-Vereinbarung nicht gefunden" };
      if (!response.ok)
        throw new ProviderError(
          `PayPal ${response.status}: Vereinbarung nicht lesbar`,
          response.status,
        );
      const state = String(body.state ?? "").toLowerCase();
      return state === "active"
        ? { ok: true }
        : { ok: false, reason: `PayPal-Vereinbarung ist „${state || "unbekannt"}“` };
    },

    async testConnection() {
      await accessToken();
      return "PayPal verbunden.";
    },
  };
}
