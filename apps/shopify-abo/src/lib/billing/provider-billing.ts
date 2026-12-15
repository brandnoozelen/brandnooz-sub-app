import { appBills, berlinDay } from "@bnz-abo/core";
import {
  PROVIDER_ORDER_JOB,
  chargebackCycle,
  completeCycle,
  enqueueJob,
  failCycle,
  findCycleByProviderPayment,
  getCycle,
  idempotencyKey,
  lockCharge,
  noteProviderPayment,
  parseIdempotencyKey,
  readPaymentRef,
  skipCycle,
  type ChargeRequest,
  type ExternalProvider,
  type Keyring,
  type Tx,
} from "@bnz-abo/db";
import type { AdminClient } from "../shopify/admin-api";
import type { ChargeResult, PaymentEvent, Provider } from "./providers";

/*
 * Weg B (Sprint A5, Konzept §2): Die App bucht beim Anbieter ab, Shopify bekommt danach eine
 * Bestellung mit eingetragener Zahlung. Wiederholungen, Mahnstufen, Pause nach dem letzten
 * Fehlversuch und die Mails sind dieselben wie bei Weg A (renewals.ts).
 */

/** Währung der Abos (Brandnooz verkauft in Euro) */
export const CURRENCY = "EUR";

/**
 * Abbuchung eines Zyklus beim Anbieter (Job billing_charge). Regel 2 wird hier noch einmal
 * geprüft. Ein wiederholter Job ruft den Anbieter mit demselben Schlüssel auf und bekommt dieselbe
 * Zahlung zurück – so wird auch eine Abbuchung ohne Ergebnis nachgefragt.
 */
export async function chargeProviderCycle(
  deps: {
    admin: AdminClient;
    provider: Provider;
    providerKind: ExternalProvider;
    keyring: Keyring;
  },
  tx: Tx,
  shopId: string,
  request: ChargeRequest,
  now = new Date(),
): Promise<Record<string, unknown>> {
  const ctx = await lockCharge(tx, request);
  if (!ctx) return { note: "Auftrag veraltet" };
  const { contract, cycle } = ctx;
  const ref = readPaymentRef(contract, deps.keyring);
  const blocked =
    contract.status !== "active" && contract.status !== "cancelled"
      ? `Abo ist ${contract.status}`
      : contract.billingProvider !== deps.providerKind
        ? "Anderer Zahlungsanbieter"
        : !contract.shopifyContractGid
          ? "Kein Vertrag in Shopify"
          : !appBills(contract.billingFrom, cycle.dueAt)
            ? "Kein Stichtag – die Altplattform rechnet ab"
            : !ref
              ? "Keine Zahlungsreferenz beim Anbieter"
              : null;
  if (blocked || !ref) {
    await skipCycle(tx, shopId, request, blocked ?? "Keine Zahlungsreferenz", now);
    return { skipped: blocked };
  }

  const result = await deps.provider.charge({
    key: idempotencyKey(request),
    amount: cycle.amount,
    currency: CURRENCY,
    // Erster Versuch: am Termin (SEPA-Vorlauf); Wiederholung: so früh wie möglich
    chargeDate: berlinDay(cycle.dueAt > now ? cycle.dueAt : now),
    ref,
    description: `brandnooz Abo ${contract.number}`,
  });
  if (result.paymentId) await noteProviderPayment(tx, request, result.paymentId);
  return {
    paymentId: result.paymentId,
    ...(await applyProviderResult(deps.admin, tx, shopId, request, result, now)),
  };
}

/** Ergebnis einer Zahlung übernehmen: bezahlt → Lieferung zählt, Bestellung in Shopify folgt */
export async function applyProviderResult(
  _admin: AdminClient,
  tx: Tx,
  shopId: string,
  request: ChargeRequest,
  result: ChargeResult,
  now = new Date(),
): Promise<Record<string, unknown>> {
  if (result.status === "pending") return { outcome: "pending" };
  if (result.status === "failed") {
    const failed = await failCycle(
      tx,
      shopId,
      { ...request, reason: result.reason, code: result.code },
      now,
    );
    return { outcome: "failed", code: result.code, result: failed?.status ?? "schon gewertet" };
  }
  const done = await completeCycle(
    tx,
    shopId,
    { contractId: request.contractId, cycle: request.cycle, orderGid: null, attemptGid: null },
    now,
  );
  if (!done) return { outcome: "paid", note: "Zyklus unbekannt" };
  // Shopify (Bestellung, nächster Termin) erst im eigenen Job: Ist Shopify gerade nicht
  // erreichbar, bleibt die Zahlung trotzdem verbucht
  if (done.status === "paid") {
    await enqueueJob(tx, {
      shopId,
      type: PROVIDER_ORDER_JOB,
      payload: { contractId: request.contractId, cycle: request.cycle },
    });
  }
  return {
    outcome: "paid",
    result: done.status,
    nextBillingAt: done.nextBillingAt?.toISOString() ?? null,
  };
}

/**
 * Ereignis aus einem Webhook des Anbieters (Job provider_event). Zahlungen ohne Schlüssel der App
 * (Altplattform, andere Systeme im selben Konto) werden ignoriert – Konzept §2 „Webhooks parallel“.
 */
export async function applyProviderEvent(
  deps: { admin: AdminClient; provider: Provider; providerKind: ExternalProvider },
  tx: Tx,
  shopId: string,
  raw: PaymentEvent,
  now = new Date(),
): Promise<Record<string, unknown>> {
  if (raw.kind === "ignore") return { note: `${raw.type} ohne Bedeutung für die Abrechnung` };
  const event = raw.key ? raw : await deps.provider.resolve(raw);
  const attempt = event.key ? parseIdempotencyKey(event.key) : null;
  const target =
    attempt ??
    (event.kind === "chargeback" && event.paymentId
      ? await findCycleByProviderPayment(tx, event.paymentId)
      : null);
  if (!target) return { note: "Zahlung stammt nicht von dieser App" };
  const ctx = await getCycle(tx, target);
  if (!ctx) return { note: "Zyklus unbekannt" };
  if (ctx.contract.billingProvider !== deps.providerKind)
    return { note: `Abo wird über ${ctx.contract.billingProvider} abgerechnet` };

  switch (event.kind) {
    case "paid": {
      if (!attempt) return { note: "Zahlung ohne Versuch" };
      if (event.paymentId) await noteProviderPayment(tx, attempt, event.paymentId);
      return applyProviderResult(
        deps.admin,
        tx,
        shopId,
        attempt,
        { status: "paid", paymentId: event.paymentId ?? "" },
        now,
      );
    }
    case "failed": {
      if (!attempt) return { note: "Fehlschlag ohne Versuch" };
      return applyProviderResult(
        deps.admin,
        tx,
        shopId,
        attempt,
        { status: "failed", paymentId: event.paymentId, code: event.code, reason: event.reason },
        now,
      );
    }
    case "chargeback": {
      const fresh = await chargebackCycle(
        tx,
        shopId,
        { ...target, reason: event.reason, code: event.code },
        now,
      );
      return { outcome: "chargeback", result: fresh ? "pausiert" : "schon vermerkt" };
    }
    default:
      return { note: `${event.type} ohne Bedeutung für die Abrechnung` };
  }
}
