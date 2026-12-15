import { timingSafeEqual } from "node:crypto";
import type { ProviderPayment } from "@bnz-abo/core";
import type { PaymentRef } from "@bnz-abo/db";

/*
 * Gemeinsame Schnittstelle für Weg B (Konzept §2 „BillingProvider“, Sprint A5): Die App bucht
 * selbst beim Anbieter ab. Jeder Aufruf ist über den Idempotenz-Schlüssel „<contractId>:<cycle>:
 * <attempt>“ wiederholbar – ein zweiter Aufruf liefert dieselbe Zahlung, nie eine zweite.
 * Mandate, Tokens und PayPal-Vereinbarungen werden nie widerrufen (CLAUDE.md Regel 3): Die
 * Anbieter-Module kennen dafür keine Aufrufe.
 */

/** fetch, in Tests ersetzbar */
export type Fetch = (url: string, init: RequestInit) => Promise<Response>;

export interface ChargeInput {
  /** Idempotenz-Schlüssel des Versuchs, zugleich Referenz beim Anbieter (eigene Zahlungen erkennen) */
  key: string;
  /** Betrag in Cent */
  amount: number;
  currency: string;
  /** Wunschtag des Einzugs (SEPA charge_date), JJJJ-MM-TT in Berliner Zeit */
  chargeDate: string;
  ref: PaymentRef;
  /** Text für den Kunden (Kontoauszug, soweit der Anbieter ihn übernimmt) */
  description: string;
}

export type ChargeResult =
  | { status: "paid"; paymentId: string }
  /** angelegt, Ergebnis kommt per Webhook bzw. Nachfrage */
  | { status: "pending"; paymentId: string | null }
  | { status: "failed"; paymentId: string | null; code: string | null; reason: string };

/** Ein Ereignis aus einem Webhook, schon geprüft und gedeutet */
export interface PaymentEvent {
  /** Eindeutig beim Anbieter (für die Idempotenz der Zustellung) */
  id: string;
  /** Kurzname fürs Protokoll, z. B. „AUTHORISATION“, „payments.confirmed“ */
  type: string;
  kind: "paid" | "failed" | "chargeback" | "ignore";
  paymentId: string | null;
  /** Unser Idempotenz-Schlüssel, falls der Webhook ihn mitliefert (sonst später nachschlagen) */
  key: string | null;
  code: string | null;
  reason: string;
}

export interface Provider {
  /** Abbuchen (bzw. den Stand derselben Abbuchung holen, wenn der Schlüssel schon benutzt wurde) */
  charge(input: ChargeInput): Promise<ChargeResult>;
  /**
   * Webhook prüfen (Signatur) und in Ereignisse zerlegen; null = Signatur ungültig.
   */
  parseWebhook(headers: Headers, rawBody: string): Promise<PaymentEvent[] | null>;
  /**
   * Ereignis vervollständigen, wenn der Webhook unseren Schlüssel nicht enthält (GoCardless: die
   * Zahlung mit ihren Metadaten nachladen). Liefert das Ereignis mit `key`, wenn es von der App
   * stammt.
   */
  resolve(event: PaymentEvent): Promise<PaymentEvent>;
  refund(input: { paymentId: string; amount: number; currency: string; key: string }): Promise<{
    refundId: string;
  }>;
  /** Zugang prüfen (Einstellungsseite) – wirft mit verständlicher Meldung */
  testConnection(): Promise<string>;
  /**
   * Umzug (A9): Ist die Referenz beim Anbieter nutzbar (Mandat aktiv, Token vorhanden)? Nur
   * lesend. Wirft ProviderError bei Zugangs- oder Netzwerkfehlern (Job wiederholen).
   */
  checkReference(ref: PaymentRef): Promise<ReferenceCheck>;
  /**
   * Täglicher Abgleich (A10): Zahlungen seit `since` (JJJJ-MM-TT) bzw. die genannten IDs, nur
   * lesend. null = der Anbieter bietet keine Abfrage (Adyen, Entscheidung 50). Wirft ProviderError
   * bei Zugangs- oder Netzwerkfehlern.
   */
  lookupPayments(input: { since: string; paymentIds: string[] }): Promise<ProviderPayment[] | null>;
}

/** So viele Zahlungen fragt der Abgleich einzeln nach (PayPal hat keine Liste) */
export const MAX_SINGLE_LOOKUPS = 300;

export type ReferenceCheck = { ok: true } | { ok: false; reason: string };

/** Fehler beim Anbieter, der kein Fehlversuch der Zahlung ist (Zugang, Netzwerk, 5xx) – Job wiederholen */
export class ProviderError extends Error {
  constructor(
    message: string,
    readonly status: number | null = null,
  ) {
    super(message);
    this.name = "ProviderError";
  }
}

export async function readJson(response: Response): Promise<Record<string, unknown>> {
  const text = await response.text();
  if (!text) return {};
  try {
    return JSON.parse(text) as Record<string, unknown>;
  } catch {
    return { raw: text.slice(0, 300) };
  }
}

/** Zeitkonstanter Vergleich zweier Zeichenketten */
export function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}
