import { createHmac } from "node:crypto";
import type { AdyenCredentials } from "./credentials";
import {
  ProviderError,
  readJson,
  safeEqual,
  type ChargeInput,
  type ChargeResult,
  type Fetch,
  type PaymentEvent,
  type Provider,
} from "./types";

/*
 * Adyen (Weg B, Konzept §2): Die App bucht mit der Checkout-API ab – gespeichertes Token
 * (storedPaymentMethodId + shopperReference), vom Händler ausgelöst (ContAuth, Subscription).
 * Ergebnis meist sofort, sonst per Standard-Webhook (AUTHORISATION). Idempotency-Key = Schlüssel
 * des Versuchs: Ein zweiter Aufruf liefert die Antwort des ersten, keine zweite Zahlung.
 * Geprüft gegen docs.adyen.com (15.12.2026). Im Sandbox-Test noch zu prüfen: Live-URL mit Präfix,
 * Typ der SEPA-Tokens, Antwort „[accepted]“.
 */

const VERSION = "v71";

export function adyenBaseUrl(credentials: AdyenCredentials, sandbox: boolean): string {
  if (sandbox) return `https://checkout-test.adyen.com/${VERSION}`;
  if (!credentials.livePrefix) throw new ProviderError("Adyen Live: Präfix der Live-URL fehlt");
  return `https://${credentials.livePrefix}-checkout-live.adyenpayments.com/checkout/${VERSION}`;
}

const REASONS: Record<string, string> = {
  Refused: "Zahlung abgelehnt",
  Cancelled: "Zahlung abgebrochen",
  Error: "Fehler beim Zahlungsanbieter",
  "Not enough balance": "Konto nicht gedeckt",
  "Expired Card": "Karte abgelaufen",
  "Blocked Card": "Karte gesperrt",
  "Invalid Card Number": "Kartennummer ungültig",
  FRAUD: "Betrugsverdacht beim Zahlungsanbieter",
  "Withdrawal amount exceeded": "Limit überschritten",
  "Authentication required": "Kunde muss die Zahlung bestätigen",
};

const ACTION_REQUIRED = new Set([
  "ChallengeShopper",
  "IdentifyShopper",
  "RedirectShopper",
  "PresentToShopper",
]);

/** Antwort von /payments deuten */
export function interpretAdyenPayment(body: Record<string, unknown>): ChargeResult {
  const resultCode = String(body.resultCode ?? "");
  const paymentId = typeof body.pspReference === "string" ? body.pspReference : null;
  if (resultCode === "Authorised" && paymentId) return { status: "paid", paymentId };
  if (resultCode === "Received" || resultCode === "Pending")
    return { status: "pending", paymentId };
  if (ACTION_REQUIRED.has(resultCode))
    return {
      status: "failed",
      paymentId,
      code: "ACTION_REQUIRED",
      reason: "Kunde muss die Zahlung bestätigen",
    };
  const refusal = typeof body.refusalReason === "string" ? body.refusalReason : null;
  const code =
    typeof body.refusalReasonCode === "string" ? body.refusalReasonCode : resultCode || null;
  return {
    status: "failed",
    paymentId,
    code,
    reason:
      (refusal && REASONS[refusal]) ??
      REASONS[resultCode] ??
      `Abgelehnt (${refusal ?? (resultCode || "ohne Grund")})`,
  };
}

/** Signatur eines Webhook-Eintrags (HMAC-SHA256, Schlüssel hex, Ergebnis base64) */
export function adyenItemSignature(item: Record<string, unknown>, hmacKey: string): string {
  const amount = (item.amount ?? {}) as Record<string, unknown>;
  const data = [
    item.pspReference,
    item.originalReference,
    item.merchantAccountCode,
    item.merchantReference,
    amount.value,
    amount.currency,
    item.eventCode,
    item.success,
  ]
    .map((v) => (v === undefined || v === null ? "" : String(v)))
    .join(":");
  return createHmac("sha256", Buffer.from(hmacKey, "hex")).update(data, "utf8").digest("base64");
}

const str = (v: unknown) => (typeof v === "string" && v !== "" ? v : null);

/** Ein (geprüfter) Eintrag als Ereignis */
export function adyenEvent(item: Record<string, unknown>): PaymentEvent {
  const eventCode = String(item.eventCode ?? "");
  const success = String(item.success) === "true";
  const psp = str(item.pspReference);
  const base = {
    id: `${psp ?? "?"}:${eventCode}:${success}`,
    type: eventCode,
    key: str(item.merchantReference),
    code: null,
    reason: str(item.reason) ?? "",
  };
  switch (eventCode) {
    case "AUTHORISATION":
      return success
        ? { ...base, kind: "paid", paymentId: psp }
        : {
            ...base,
            kind: "failed",
            paymentId: psp,
            reason:
              (base.reason && REASONS[base.reason]) ?? `Abgelehnt (${base.reason || "ohne Grund"})`,
          };
    case "CHARGEBACK":
      return {
        ...base,
        kind: "chargeback",
        paymentId: str(item.originalReference) ?? psp,
        reason: `Chargeback${base.reason ? ` (${base.reason})` : ""}`,
      };
    default:
      return { ...base, kind: "ignore", paymentId: str(item.originalReference) ?? psp };
  }
}

export function adyenProvider(
  credentials: AdyenCredentials,
  sandbox: boolean,
  fetchImpl: Fetch = fetch,
): Provider {
  const call = async (path: string, body: unknown, idempotencyKey?: string) => {
    const response = await fetchImpl(`${adyenBaseUrl(credentials, sandbox)}${path}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-api-key": credentials.apiKey,
        ...(idempotencyKey ? { "idempotency-key": idempotencyKey } : {}),
      },
      body: JSON.stringify(body),
    });
    return { response, body: await readJson(response) };
  };

  return {
    async charge(input: ChargeInput): Promise<ChargeResult> {
      if (input.ref.provider !== "adyen")
        throw new ProviderError("Zahlungsreferenz ist nicht Adyen");
      const { response, body } = await call(
        "/payments",
        {
          amount: { currency: input.currency, value: input.amount },
          reference: input.key,
          merchantAccount: credentials.merchantAccount,
          paymentMethod: {
            type: input.ref.paymentMethodType ?? "scheme",
            storedPaymentMethodId: input.ref.storedPaymentMethodId,
          },
          shopperReference: input.ref.shopperReference,
          shopperInteraction: "ContAuth",
          recurringProcessingModel: "Subscription",
          shopperStatement: input.description.slice(0, 22),
        },
        input.key,
      );
      if (response.ok) return interpretAdyenPayment(body);
      // 422: Anfrage passt nicht zum Token (z. B. Token gelöscht) – Fehlversuch der Zahlung
      if (response.status === 422)
        return {
          status: "failed",
          paymentId: null,
          code: str(body.errorCode),
          reason: `Abgelehnt (${str(body.message) ?? "ungültige Zahlungsdaten"})`,
        };
      throw new ProviderError(
        `Adyen ${response.status}: ${str(body.message) ?? "unbekannter Fehler"}`,
        response.status,
      );
    },

    parseWebhook(_headers: Headers, rawBody: string): Promise<PaymentEvent[] | null> {
      let parsed: { notificationItems?: { NotificationRequestItem?: Record<string, unknown> }[] };
      try {
        parsed = JSON.parse(rawBody) as typeof parsed;
      } catch {
        return Promise.resolve(null);
      }
      const items = (parsed.notificationItems ?? []).map((n) => n.NotificationRequestItem ?? {});
      if (items.length === 0) return Promise.resolve(null);
      for (const item of items) {
        const additional = (item.additionalData ?? {}) as Record<string, unknown>;
        const signature = str(additional.hmacSignature);
        if (!signature || !safeEqual(signature, adyenItemSignature(item, credentials.hmacKey)))
          return Promise.resolve(null);
      }
      return Promise.resolve(items.map(adyenEvent));
    },

    resolve: (event) => Promise.resolve(event),

    async refund({ paymentId, amount, currency, key }) {
      const { response, body } = await call(
        `/payments/${encodeURIComponent(paymentId)}/refunds`,
        {
          amount: { currency, value: amount },
          merchantAccount: credentials.merchantAccount,
          reference: key,
        },
        key,
      );
      if (!response.ok || !str(body.pspReference))
        throw new ProviderError(`Adyen-Erstattung ${response.status}: ${str(body.message) ?? ""}`);
      return { refundId: String(body.pspReference) };
    },

    // Checkout-API hat keine Abfrage einzelner Zahlungen: Der Abgleich prüft Adyen nur über
    // hängende Abbuchungen und die Bestellungen in Shopify (Entscheidung 50)
    lookupPayments: () => Promise.resolve(null),

    async checkReference(ref) {
      if (ref.provider !== "adyen") return { ok: false, reason: "Referenz ist nicht Adyen" };
      // Gespeicherte Zahlungsarten des Kunden (Checkout-API, nur lesend)
      const query = new URLSearchParams({
        merchantAccount: credentials.merchantAccount,
        shopperReference: ref.shopperReference,
      });
      const response = await fetchImpl(
        `${adyenBaseUrl(credentials, sandbox)}/storedPaymentMethods?${query.toString()}`,
        { method: "GET", headers: { "x-api-key": credentials.apiKey } },
      );
      const body = await readJson(response);
      if (!response.ok)
        throw new ProviderError(
          `Adyen ${response.status}: ${str(body.message) ?? "unbekannter Fehler"}`,
          response.status,
        );
      const stored = Array.isArray(body.storedPaymentMethods)
        ? (body.storedPaymentMethods as { id?: string }[])
        : [];
      return stored.some((m) => m.id === ref.storedPaymentMethodId)
        ? { ok: true }
        : { ok: false, reason: "Adyen-Token zu diesem Kunden nicht gefunden" };
    },

    async testConnection() {
      const { response, body } = await call("/paymentMethods", {
        merchantAccount: credentials.merchantAccount,
      });
      if (!response.ok)
        throw new ProviderError(
          response.status === 401 || response.status === 403
            ? "Adyen: API-Key ungültig oder ohne Recht für Zahlungen"
            : `Adyen ${response.status}: ${str(body.message) ?? "unbekannter Fehler"}`,
          response.status,
        );
      const methods = Array.isArray(body.paymentMethods) ? body.paymentMethods.length : 0;
      return `Adyen verbunden (${methods} Zahlungsarten im Merchant Account).`;
    },
  };
}
