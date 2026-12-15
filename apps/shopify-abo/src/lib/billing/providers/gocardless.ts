import { createHmac } from "node:crypto";
import type { ProviderPayment } from "@bnz-abo/core";
import type { GoCardlessCredentials } from "./credentials";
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
 * GoCardless / SEPA-Lastschrift (Weg B, Konzept §2): Zahlung auf das vorhandene Mandat mit
 * charge_date = Termin. Die App legt sie `sepaLeadDays` vorher an; liegt der Termin vor dem
 * frühestmöglichen Einzug des Mandats, wird der frühestmögliche Tag genommen (sonst lehnt
 * GoCardless ab). Ergebnis per Webhook: confirmed → bezahlt, failed → Wiederholung/Mahnung,
 * charged_back / late_failure_settled → Rücklastschrift. Die App verarbeitet nur Zahlungen mit
 * ihrem Schlüssel in den Metadaten (abo_key) – die der Altplattform nicht (Konzept §2 Regel 3).
 * Geprüft gegen docs.gocardless.com (15.12.2026).
 */

const API_VERSION = "2015-07-06";

export const gocardlessBaseUrl = (sandbox: boolean) =>
  sandbox ? "https://api-sandbox.gocardless.com" : "https://api.gocardless.com";

const INACTIVE_MANDATE = new Set([
  "cancelled",
  "failed",
  "expired",
  "consumed",
  "blocked",
  "suspended_by_payer",
]);

const CAUSES: Record<string, string> = {
  insufficient_funds: "Konto nicht gedeckt",
  refer_to_payer: "Bank verweist an den Kunden",
  bank_account_closed: "Konto aufgelöst",
  bank_account_transferred: "Konto gewechselt",
  invalid_bank_details: "Kontodaten ungültig",
  mandate_cancelled: "SEPA-Mandat gekündigt",
  mandate_expired: "SEPA-Mandat abgelaufen",
  mandate_suspended_by_payer: "SEPA-Mandat vom Kunden gesperrt",
  authorisation_disputed: "Kunde bestreitet die Lastschrift",
  direct_debit_not_enabled: "Konto erlaubt keine Lastschrift",
  payment_stopped: "Kunde hat die Lastschrift gestoppt",
};

const PAID = new Set(["confirmed", "paid_out"]);
const FAILED = new Set(["failed", "cancelled", "customer_approval_denied", "charged_back"]);

/** Zahlung (Antwort oder Nachfrage) deuten */
export function interpretGoCardlessPayment(payment: Record<string, unknown>): ChargeResult {
  const id = typeof payment.id === "string" ? payment.id : null;
  const status = String(payment.status ?? "");
  if (PAID.has(status) && id) return { status: "paid", paymentId: id };
  if (FAILED.has(status))
    return {
      status: "failed",
      paymentId: id,
      code: status,
      reason: status === "charged_back" ? "Rücklastschrift" : `Lastschrift ${status}`,
    };
  return { status: "pending", paymentId: id };
}

/** Zahlung für den Abgleich (A10) */
export function gocardlessPayment(payment: Record<string, unknown>): ProviderPayment {
  const status = String(payment.status ?? "");
  const r = interpretGoCardlessPayment(payment);
  const metadata = (payment.metadata ?? {}) as { abo_key?: unknown };
  return {
    paymentId: String(payment.id ?? ""),
    key: typeof metadata.abo_key === "string" ? metadata.abo_key : null,
    status:
      status === "charged_back" || status === "late_failure_settled" ? "chargeback" : r.status,
    amount: typeof payment.amount === "number" ? payment.amount : null,
  };
}

/** Webhook-Signatur: HMAC-SHA256 des rohen Bodys mit dem Secret, hex */
export const gocardlessSignature = (rawBody: string, secret: string) =>
  createHmac("sha256", secret).update(rawBody, "utf8").digest("hex");

interface GcEvent {
  id?: string;
  resource_type?: string;
  action?: string;
  links?: { payment?: string; mandate?: string };
  details?: { cause?: string; description?: string; reason_code?: string };
}

/** Ein Ereignis deuten (Schlüssel fehlt noch – den liefert `resolve`) */
export function gocardlessEvent(e: GcEvent): PaymentEvent {
  const action = e.action ?? "";
  const cause = e.details?.cause ?? null;
  const base = {
    id: e.id ?? "?",
    type: `${e.resource_type ?? "?"}.${action}`,
    paymentId: e.links?.payment ?? null,
    key: null,
    code: e.details?.reason_code ?? cause,
    reason: (cause && CAUSES[cause]) ?? e.details?.description ?? `Lastschrift ${action}`,
  };
  if (e.resource_type !== "payments") return { ...base, kind: "ignore" };
  switch (action) {
    case "confirmed":
    case "paid_out":
      return { ...base, kind: "paid" };
    case "failed":
    case "cancelled":
    case "customer_approval_denied":
      return { ...base, kind: "failed" };
    case "charged_back":
    case "late_failure_settled":
      return { ...base, kind: "chargeback", reason: `Rücklastschrift: ${base.reason}` };
    default:
      return { ...base, kind: "ignore" };
  }
}

const later = (a: string, b: string | null | undefined) => (b && b > a ? b : a);

export function gocardlessProvider(
  credentials: GoCardlessCredentials,
  sandbox: boolean,
  fetchImpl: Fetch = fetch,
): Provider {
  const call = async (
    method: "GET" | "POST",
    path: string,
    body?: unknown,
    idempotencyKey?: string,
  ) => {
    const response = await fetchImpl(`${gocardlessBaseUrl(sandbox)}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${credentials.accessToken}`,
        "gocardless-version": API_VERSION,
        accept: "application/json",
        ...(body ? { "content-type": "application/json" } : {}),
        ...(idempotencyKey ? { "idempotency-key": idempotencyKey } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    return { response, body: await readJson(response) };
  };
  const apiError = (body: Record<string, unknown>) =>
    (body.error ?? {}) as {
      message?: string;
      type?: string;
      errors?: {
        reason?: string;
        message?: string;
        links?: { conflicting_resource_id?: string };
      }[];
    };
  const fail = (status: number, body: Record<string, unknown>, what: string): never => {
    throw new ProviderError(
      `GoCardless ${what} ${status}: ${apiError(body).message ?? "unbekannter Fehler"}`,
      status,
    );
  };
  const getPayment = async (id: string) => {
    const { response, body } = await call("GET", `/payments/${encodeURIComponent(id)}`);
    if (!response.ok) fail(response.status, body, "Zahlung");
    return (body.payments ?? {}) as Record<string, unknown>;
  };

  return {
    async lookupPayments({ since }) {
      // Liste nach Einzugstag, 500 je Seite; Zahlungen der Altplattform haben keinen abo_key
      const out: ProviderPayment[] = [];
      let after: string | null = null;
      for (let page = 0; page < 200; page++) {
        const query = new URLSearchParams({ "charge_date[gte]": since, limit: "500" });
        if (after) query.set("after", after);
        const { response, body } = await call("GET", `/payments?${query.toString()}`);
        if (!response.ok) fail(response.status, body, "Zahlungsliste");
        for (const p of (body.payments ?? []) as Record<string, unknown>[])
          out.push(gocardlessPayment(p));
        after =
          ((body.meta as { cursors?: { after?: string | null } } | undefined)?.cursors?.after ??
            null) ||
          null;
        if (!after) break;
      }
      return out;
    },

    async charge(input: ChargeInput): Promise<ChargeResult> {
      if (input.ref.provider !== "gocardless")
        throw new ProviderError("Zahlungsreferenz ist nicht GoCardless");
      const mandateId = input.ref.mandateId;
      const m = await call("GET", `/mandates/${encodeURIComponent(mandateId)}`);
      if (m.response.status === 404)
        return {
          status: "failed",
          paymentId: null,
          code: "mandate_not_found",
          reason: "SEPA-Mandat nicht gefunden",
        };
      if (!m.response.ok) fail(m.response.status, m.body, "Mandat");
      const mandate = (m.body.mandates ?? {}) as {
        status?: string;
        next_possible_charge_date?: string | null;
      };
      if (mandate.status && INACTIVE_MANDATE.has(mandate.status))
        return {
          status: "failed",
          paymentId: null,
          code: `mandate_${mandate.status}`,
          reason: `SEPA-Mandat nicht mehr gültig (${mandate.status})`,
        };

      const { response, body } = await call(
        "POST",
        "/payments",
        {
          payments: {
            amount: input.amount,
            currency: input.currency,
            charge_date: later(input.chargeDate, mandate.next_possible_charge_date),
            description: input.description,
            metadata: { abo_key: input.key },
            links: { mandate: mandateId },
          },
        },
        input.key,
      );
      if (response.ok)
        return interpretGoCardlessPayment((body.payments ?? {}) as Record<string, unknown>);
      const error = apiError(body);
      // Derselbe Schlüssel schon benutzt (Job wiederholt): die damals angelegte Zahlung nachfragen
      const conflict = error.errors?.find((e) => e.reason === "idempotent_creation_conflict");
      const existing = conflict?.links?.conflicting_resource_id;
      if (response.status === 409 && existing)
        return interpretGoCardlessPayment(await getPayment(existing));
      // Fachlich abgelehnt (Mandat inaktiv, Betrag …): Fehlversuch der Zahlung
      if (response.status === 422)
        return {
          status: "failed",
          paymentId: null,
          code: error.errors?.[0]?.reason ?? error.type ?? null,
          reason: `Abgelehnt (${error.errors?.[0]?.message ?? error.message ?? "ungültig"})`,
        };
      return fail(response.status, body, "Zahlung");
    },

    parseWebhook(headers: Headers, rawBody: string): Promise<PaymentEvent[] | null> {
      const signature = headers.get("webhook-signature") ?? "";
      if (
        !signature ||
        !safeEqual(signature, gocardlessSignature(rawBody, credentials.webhookSecret))
      )
        return Promise.resolve(null);
      let parsed: { events?: GcEvent[] };
      try {
        parsed = JSON.parse(rawBody) as typeof parsed;
      } catch {
        return Promise.resolve(null);
      }
      return Promise.resolve((parsed.events ?? []).map(gocardlessEvent));
    },

    async resolve(event: PaymentEvent): Promise<PaymentEvent> {
      if (event.kind === "ignore" || !event.paymentId) return event;
      const payment = await getPayment(event.paymentId);
      const metadata = (payment.metadata ?? {}) as Record<string, unknown>;
      return { ...event, key: typeof metadata.abo_key === "string" ? metadata.abo_key : null };
    },

    async refund({ paymentId, amount, key }) {
      const { response, body } = await call(
        "POST",
        "/refunds",
        {
          refunds: {
            amount,
            // Summe aller Erstattungen dieser Zahlung – die App erstattet je Zahlung höchstens einmal
            total_amount_confirmation: amount,
            metadata: { abo_key: key },
            links: { payment: paymentId },
          },
        },
        key,
      );
      if (!response.ok) fail(response.status, body, "Erstattung");
      return { refundId: String((body.refunds as { id?: string } | undefined)?.id ?? "") };
    },

    async checkReference(ref) {
      if (ref.provider !== "gocardless")
        return { ok: false, reason: "Referenz ist nicht GoCardless" };
      const { response, body } = await call(
        "GET",
        `/mandates/${encodeURIComponent(ref.mandateId)}`,
      );
      if (response.status === 404) return { ok: false, reason: "SEPA-Mandat nicht gefunden" };
      if (!response.ok) fail(response.status, body, "Mandat");
      const mandate = (body.mandates ?? {}) as {
        status?: string;
        links?: { customer?: string };
      };
      if (mandate.status && INACTIVE_MANDATE.has(mandate.status))
        return { ok: false, reason: `SEPA-Mandat nicht mehr gültig (${mandate.status})` };
      if (ref.customerId && mandate.links?.customer && mandate.links.customer !== ref.customerId)
        return { ok: false, reason: "Mandat gehört zu einem anderen GoCardless-Kunden" };
      return { ok: true };
    },

    async testConnection() {
      const { response, body } = await call("GET", "/creditors?limit=1");
      if (response.status === 401 || response.status === 403)
        throw new ProviderError("GoCardless: Access Token ungültig", response.status);
      if (!response.ok) fail(response.status, body, "Verbindung");
      const creditor = (body.creditors as { name?: string }[] | undefined)?.[0];
      return `GoCardless verbunden${creditor?.name ? ` (Gläubiger ${creditor.name})` : ""}.`;
    },
  };
}
