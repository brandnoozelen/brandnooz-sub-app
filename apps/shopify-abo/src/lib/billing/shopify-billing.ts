import { appBills, formatPrice, priceForDelivery, type PlanTerms } from "@bnz-abo/core";
import {
  PAYMENT_UPDATE_JOB,
  completeCycle,
  enqueueJob,
  failCycle,
  getCycle,
  idempotencyKey,
  lockCharge,
  markOrderSynced,
  markPrepaidSwitched,
  noteAttempt,
  orderKey,
  parseIdempotencyKey,
  parseOrderKey,
  skipCycle,
  type ChargeContext,
  type ChargeRequest,
  type ContractStatusAction,
  type Tx,
} from "@bnz-abo/db";
import { ORDER_TAGS_JOB } from "../orders/order-tags";
import type { AdminClient } from "../shopify/admin-api";
import { INTERVAL } from "../plans/selling-plan";
import { PAYMENT_METHOD_NAMES } from "./providers/credentials";

/*
 * Abrechnung über Shopify (Weg A, Sprint A4). Je fälligem Zyklus ein Billing Attempt mit
 * Idempotenz-Schlüssel „<contractId>:<cycle>:<attempt>“ – ein wiederholter Job oder eine Nachfrage
 * legt in Shopify nie eine zweite Abbuchung an, sondern bekommt denselben Versuch zurück.
 * Kein Bulk Charge: der kennt keinen Filter je Vertrag und würde auch Verträge abbuchen, die noch
 * die Altplattform abrechnet (CLAUDE.md Regel 2, ENTSCHEIDUNGEN Nr. 19).
 *
 * Felder geprüft gegen die Admin-API 2026-10 (shopify.dev, 14.12.2026); `state` ersetzt die
 * veralteten Felder ready/errorCode/order. Beim ersten Test im Entwicklungsshop prüfen:
 * Zyklus-Auswahl ohne billingCycleSelector, Preis je Lieferung bei Prepaid.
 */

export const PAYMENT_OK_TAG = "payment-ok";

interface UserError {
  message: string;
  code?: string | null;
}

function check(errors: UserError[] | undefined, what: string): void {
  if (errors && errors.length > 0)
    throw new Error(`${what}: ${errors.map((e) => e.message).join("; ")}`);
}

const ATTEMPT_FIELDS = /* GraphQL */ `
  id
  idempotencyKey
  state {
    __typename
    ... on SubscriptionBillingAttemptSuccessState {
      order {
        id
      }
    }
    ... on SubscriptionBillingAttemptFailedState {
      error {
        __typename
        ... on SubscriptionBillingAttemptPaymentError {
          code
        }
        ... on SubscriptionBillingAttemptInventoryError {
          code
        }
      }
    }
  }
`;

const ATTEMPT_CREATE = /* GraphQL */ `
  mutation AboBillingAttempt($contractId: ID!, $input: SubscriptionBillingAttemptInput!) {
    subscriptionBillingAttemptCreate(
      subscriptionContractId: $contractId
      subscriptionBillingAttemptInput: $input
    ) {
      subscriptionBillingAttempt {
        ${ATTEMPT_FIELDS}
      }
      userErrors {
        code
        message
      }
    }
  }
`;

const ATTEMPT_QUERY = /* GraphQL */ `
  query AboBillingAttemptState($id: ID!) {
    subscriptionBillingAttempt(id: $id) {
      ${ATTEMPT_FIELDS}
    }
  }
`;

export interface ShopifyAttempt {
  id: string;
  idempotencyKey: string;
  state: {
    __typename: string;
    order?: { id: string } | null;
    error?: { __typename: string; code?: string | null } | null;
  } | null;
}

export type AttemptOutcome =
  | { kind: "pending" }
  | { kind: "success"; orderGid: string | null }
  | { kind: "failed"; code: string | null; reason: string };

/** Fehlercodes, bei denen der Kunde eine neue Zahlungsart hinterlegen muss */
const PAYMENT_METHOD_CODES = new Set([
  "EXPIRED_CARD",
  "EXPIRED_PAYMENT_METHOD",
  "INVALID_PAYMENT_METHOD",
  "PAYMENT_METHOD_NOT_FOUND",
  "PAYMENT_METHOD_NOT_SPECIFIED",
  "PAYMENT_METHOD_DECLINED",
  "PAYMENT_METHOD_UNSUPPORTED",
  "BUYER_CANCELED_PAYMENT_METHOD",
  "INVALID_CUSTOMER_BILLING_AGREEMENT",
  "CARD_NUMBER_INCORRECT",
  "INVALID_EXPIRY_DATE",
  "AUTHENTICATION_REQUIRED",
  "ACTION_REQUIRED",
]);

export const needsNewPaymentMethod = (code: string | null) =>
  code !== null && PAYMENT_METHOD_CODES.has(code);

const REASONS: Record<string, string> = {
  INSUFFICIENT_FUNDS: "Konto nicht gedeckt",
  CARD_DECLINED: "Karte abgelehnt",
  EXPIRED_CARD: "Karte abgelaufen",
  EXPIRED_PAYMENT_METHOD: "Zahlungsart abgelaufen",
  PAYMENT_METHOD_NOT_FOUND: "Keine Zahlungsart hinterlegt",
  PAYMENT_METHOD_NOT_SPECIFIED: "Keine Zahlungsart hinterlegt",
  INSUFFICIENT_INVENTORY: "Nicht genug Bestand",
  INVALID_CUSTOMER_BILLING_AGREEMENT: "PayPal-Vereinbarung ungültig",
  FRAUD_SUSPECTED: "Betrugsverdacht beim Zahlungsanbieter",
  ACTION_REQUIRED: "Kunde muss die Zahlung bestätigen",
};

/** Zustand eines Billing Attempts deuten */
export function interpretAttempt(attempt: ShopifyAttempt): AttemptOutcome {
  const state = attempt.state;
  switch (state?.__typename) {
    case "SubscriptionBillingAttemptSuccessState":
      return { kind: "success", orderGid: state.order?.id ?? null };
    case "SubscriptionBillingAttemptFailedState": {
      const code = state.error?.code ?? null;
      return {
        kind: "failed",
        code,
        reason: (code && REASONS[code]) ?? `Abgelehnt (${code ?? "ohne Code"})`,
      };
    }
    // 3-D Secure o. Ä.: ohne den Kunden geht es nicht weiter – zählt als Fehlversuch
    case "SubscriptionBillingAttemptActionRequiredState":
      return { kind: "failed", code: "ACTION_REQUIRED", reason: REASONS.ACTION_REQUIRED! };
    default:
      return { kind: "pending" };
  }
}

const SET_NEXT_BILLING = /* GraphQL */ `
  mutation AboNextBilling($id: ID!, $date: DateTime!) {
    subscriptionContractSetNextBillingDate(contractId: $id, date: $date) {
      contract {
        id
      }
      userErrors {
        message
      }
    }
  }
`;

const TAG = /* GraphQL */ `
  mutation AboPaymentOk($id: ID!, $tags: [String!]!) {
    tagsAdd(id: $id, tags: $tags) {
      userErrors {
        message
      }
    }
  }
`;

/** Nächster Termin am Vertrag in Shopify (nach jeder bezahlten Lieferung) */
export async function setNextBillingDate(admin: AdminClient, contractGid: string, date: Date) {
  const r = await admin.graphql<{
    subscriptionContractSetNextBillingDate: { userErrors: UserError[] };
  }>(SET_NEXT_BILLING, { id: contractGid, date: date.toISOString() });
  check(r.subscriptionContractSetNextBillingDate.userErrors, "Nächster Termin");
}

/** Tag `payment-ok` an die Bestellung – easyDHL druckt nur damit (idempotent) */
export async function tagPaymentOk(admin: AdminClient, orderGid: string) {
  const t = await admin.graphql<{ tagsAdd: { userErrors: UserError[] } }>(TAG, {
    id: orderGid,
    tags: [PAYMENT_OK_TAG],
  });
  check(t.tagsAdd.userErrors, "Tag payment-ok");
}

/**
 * Ergebnis eines Versuchs in die App übernehmen und Shopify nachziehen: bei Erfolg nächster
 * Termin am Vertrag und Tag `payment-ok` an der Bestellung (easyDHL druckt nur damit), bei
 * Ablehnung Wiederholung bzw. Pause, beim ersten Fehlversuch mit ungültiger Zahlungsart die
 * Update-Mail von Shopify. Alles idempotent.
 */
export async function applyOutcome(
  admin: AdminClient,
  tx: Tx,
  shopId: string,
  request: ChargeRequest,
  attemptGid: string | null,
  outcome: AttemptOutcome,
  now = new Date(),
): Promise<Record<string, unknown>> {
  if (outcome.kind === "pending") return { outcome: "pending" };
  if (outcome.kind === "success") {
    const done = await completeCycle(
      tx,
      shopId,
      {
        contractId: request.contractId,
        cycle: request.cycle,
        orderGid: outcome.orderGid,
        attemptGid,
      },
      now,
    );
    if (!done) return { outcome: "success", note: "Zyklus unbekannt" };
    if (done.nextBillingAt && done.shopifyContractGid)
      await setNextBillingDate(admin, done.shopifyContractGid, done.nextBillingAt);
    if (outcome.orderGid) {
      await tagPaymentOk(admin, outcome.orderGid);
      // Abo-App (A8): übrige Bestell-Tags für easyDHL, mit dem Abo (Geschenk, Abonnent)
      await enqueueJob(tx, {
        shopId,
        type: ORDER_TAGS_JOB,
        payload: { orderGid: outcome.orderGid, contractId: request.contractId },
      });
    }
    return {
      outcome: "success",
      result: done.status,
      nextBillingAt: done.nextBillingAt?.toISOString() ?? null,
    };
  }
  const failed = await failCycle(
    tx,
    shopId,
    { ...request, reason: outcome.reason, code: outcome.code },
    now,
  );
  if (failed?.firstFailure && needsNewPaymentMethod(outcome.code)) {
    await enqueueJob(tx, {
      shopId,
      type: PAYMENT_UPDATE_JOB,
      payload: { contractId: request.contractId },
    });
  }
  return { outcome: "failed", code: outcome.code, result: failed?.status ?? "schon gewertet" };
}

/**
 * Abbuchung eines Zyklus (Job billing_charge). Prüft Regel 2 hier noch einmal, stellt Prepaid
 * „weiter monatlich“ vor der ersten Abbuchung nach dem Block um, legt den Billing Attempt an und
 * übernimmt ein schon bekanntes Ergebnis sofort (sonst kommt es per Webhook bzw. Nachfrage).
 */
export async function chargeCycle(
  admin: AdminClient,
  tx: Tx,
  shopId: string,
  request: ChargeRequest,
  now = new Date(),
): Promise<Record<string, unknown>> {
  const ctx = await lockCharge(tx, request);
  if (!ctx) return { note: "Auftrag veraltet" };
  const { contract, cycle } = ctx;
  // Seit dem Einreihen kann sich etwas geändert haben (Pause in Shopify, Kohorte zurückgenommen):
  // dann ausfallen lassen statt abbuchen
  const blocked =
    contract.status !== "active" && contract.status !== "cancelled"
      ? `Abo ist ${contract.status}`
      : contract.billingProvider !== "shopify" || !contract.shopifyContractGid
        ? "Nicht über Shopify abgerechnet"
        : !appBills(contract.billingFrom, cycle.dueAt)
          ? "Kein Stichtag – die Altplattform rechnet ab"
          : null;
  if (blocked) {
    await skipCycle(tx, shopId, request, blocked, now);
    return { skipped: blocked };
  }

  if (needsPrepaidSwitch(ctx)) {
    const details = await switchPrepaidToDelivery(admin, ctx);
    await markPrepaidSwitched(tx, shopId, contract.id, now, details);
  }

  const r = await admin.graphql<{
    subscriptionBillingAttemptCreate: {
      subscriptionBillingAttempt: ShopifyAttempt | null;
      userErrors: UserError[];
    };
  }>(ATTEMPT_CREATE, {
    contractId: contract.shopifyContractGid,
    input: { idempotencyKey: idempotencyKey(request), originTime: cycle.dueAt.toISOString() },
  });
  const created = r.subscriptionBillingAttemptCreate;
  if (created.userErrors.length > 0 || !created.subscriptionBillingAttempt) {
    // Vom Vertrag abgelehnt (z. B. gekündigt, ohne Zahlungsart): ein Fehlversuch, kein Job-Fehler
    const message = created.userErrors.map((e) => e.message).join("; ") || "Kein Versuch angelegt";
    const code = created.userErrors[0]?.code ?? null;
    return applyOutcome(
      admin,
      tx,
      shopId,
      request,
      null,
      { kind: "failed", code, reason: message },
      now,
    );
  }
  const attempt = created.subscriptionBillingAttempt;
  await noteAttempt(tx, request, attempt.id);
  return {
    attempt: attempt.id,
    ...(await applyOutcome(admin, tx, shopId, request, attempt.id, interpretAttempt(attempt), now)),
  };
}

/**
 * Ergebnis eines Versuchs aus Shopify holen (Webhook subscription_billing_attempts/* oder
 * Nachfrage) und übernehmen. Versuche, die nicht von dieser App stammen, werden ignoriert.
 */
export async function syncAttempt(
  admin: AdminClient,
  tx: Tx,
  shopId: string,
  attemptGid: string,
  now = new Date(),
): Promise<Record<string, unknown>> {
  const { subscriptionBillingAttempt: attempt } = await admin.graphql<{
    subscriptionBillingAttempt: ShopifyAttempt | null;
  }>(ATTEMPT_QUERY, { id: attemptGid });
  if (!attempt) throw new Error(`Versuch ${attemptGid} nicht gefunden`);
  const request = parseIdempotencyKey(attempt.idempotencyKey);
  if (!request) {
    // Weg B: Bestellung zu einer Zahlung beim Anbieter
    const order = parseOrderKey(attempt.idempotencyKey);
    if (!order) return { note: "Versuch stammt nicht von dieser App" };
    return {
      ...order,
      ...(await applyOrderAttempt(admin, tx, shopId, order, attempt, now)),
    };
  }
  return {
    contractId: request.contractId,
    cycle: request.cycle,
    ...(await applyOutcome(admin, tx, shopId, request, attempt.id, interpretAttempt(attempt), now)),
  };
}

/** Prepaid „weiter monatlich“: die erste Abbuchung nach dem Block braucht den Vertrag je Lieferung */
export function needsPrepaidSwitch({ contract, cycle }: Pick<ChargeContext, "contract" | "cycle">) {
  return (
    contract.terms.prepaid?.after === "continue" &&
    contract.prepaidThrough !== null &&
    cycle.cycle > contract.prepaidThrough &&
    contract.prepaidSwitchedAt === null
  );
}

/** Preis je Lieferung nach dem Block, als Dezimalzahl für Shopify („19.99“) */
export function deliveryPrice(
  basePrice: number,
  terms: PlanTerms,
  delivery: number,
  lines: number,
) {
  const cents = priceForDelivery(basePrice, terms, delivery, lines);
  return (cents / 100).toFixed(2);
}

const CONTRACT_POLICY = /* GraphQL */ `
  query AboContractPolicy($id: ID!) {
    subscriptionContract(id: $id) {
      billingPolicy {
        interval
        intervalCount
      }
      lines(first: 50) {
        nodes {
          id
          variantId
        }
      }
    }
  }
`;

const DRAFT_BEGIN = /* GraphQL */ `
  mutation AboDraftBegin($id: ID!) {
    subscriptionContractUpdate(contractId: $id) {
      draft {
        id
      }
      userErrors {
        message
      }
    }
  }
`;

const DRAFT_UPDATE = /* GraphQL */ `
  mutation AboDraftPolicy($id: ID!, $input: SubscriptionDraftInput!) {
    subscriptionDraftUpdate(draftId: $id, input: $input) {
      userErrors {
        message
      }
    }
  }
`;

const DRAFT_LINE = /* GraphQL */ `
  mutation AboDraftLine($id: ID!, $lineId: ID!, $input: SubscriptionLineUpdateInput!) {
    subscriptionDraftLineUpdate(draftId: $id, lineId: $lineId, input: $input) {
      userErrors {
        message
      }
    }
  }
`;

const DRAFT_COMMIT = /* GraphQL */ `
  mutation AboDraftCommit($id: ID!) {
    subscriptionDraftCommit(draftId: $id) {
      contract {
        id
      }
      userErrors {
        message
      }
    }
  }
`;

/**
 * Vertrag in Shopify von „Abrechnung alle n Monate“ auf „je Lieferung“ umstellen, Preis je Position
 * auf den Lieferpreis. Ist die Abrechnung schon je Lieferung (früherer Lauf), wird nichts geändert.
 * Draft-API: laut Doku veraltet zugunsten der Calculation-API, in 2026-10 aber vorhanden.
 */
async function switchPrepaidToDelivery(
  admin: AdminClient,
  { contract, cycle, lines }: ChargeContext,
): Promise<Record<string, unknown>> {
  const gid = contract.shopifyContractGid!;
  const terms = contract.terms;
  const { subscriptionContract: current } = await admin.graphql<{
    subscriptionContract: {
      billingPolicy: { interval: string; intervalCount: number };
      lines: { nodes: { id: string; variantId: string | null }[] };
    } | null;
  }>(CONTRACT_POLICY, { id: gid });
  if (!current) throw new Error(`Vertrag ${gid} nicht gefunden`);
  const interval = INTERVAL[terms.intervalUnit];
  if (
    current.billingPolicy.interval === interval &&
    current.billingPolicy.intervalCount === terms.intervalCount
  )
    return { note: "schon je Lieferung" };

  const begin = await admin.graphql<{
    subscriptionContractUpdate: { draft: { id: string } | null; userErrors: UserError[] };
  }>(DRAFT_BEGIN, { id: gid });
  check(begin.subscriptionContractUpdate.userErrors, "Vertrag ändern");
  const draftId = begin.subscriptionContractUpdate.draft?.id;
  if (!draftId) throw new Error("Vertrag ändern: kein Entwurf");

  const anchors = terms.fixed?.days.map((day) => ({ type: "MONTHDAY", day }));
  const u = await admin.graphql<{ subscriptionDraftUpdate: { userErrors: UserError[] } }>(
    DRAFT_UPDATE,
    {
      id: draftId,
      input: {
        billingPolicy: {
          interval,
          intervalCount: terms.intervalCount,
          ...(anchors ? { anchors } : {}),
        },
      },
    },
  );
  check(u.subscriptionDraftUpdate.userErrors, "Abrechnung je Lieferung");

  const prices: Record<string, string> = {};
  for (const line of lines) {
    const target = current.lines.nodes.find((n) => n.variantId === line.variantGid);
    if (!target) continue;
    const price = deliveryPrice(line.basePrice, terms, cycle.cycle, lines.length);
    prices[line.title] = price;
    const l = await admin.graphql<{ subscriptionDraftLineUpdate: { userErrors: UserError[] } }>(
      DRAFT_LINE,
      { id: draftId, lineId: target.id, input: { currentPrice: price } },
    );
    check(l.subscriptionDraftLineUpdate.userErrors, `Preis ${line.title}`);
  }

  const c = await admin.graphql<{ subscriptionDraftCommit: { userErrors: UserError[] } }>(
    DRAFT_COMMIT,
    { id: draftId },
  );
  check(c.subscriptionDraftCommit.userErrors, "Vertrag speichern");
  return { from: current.billingPolicy, prices, amount: formatPrice(cycle.amount) };
}

const STATUS_MUTATION: Record<ContractStatusAction, string> = {
  pause: "subscriptionContractPause",
  fail: "subscriptionContractFail",
  cancel: "subscriptionContractCancel",
  activate: "subscriptionContractActivate",
};

/**
 * Status des Vertrags in Shopify setzen (Job contract_status). Ein schon beendeter Vertrag
 * (CONTRACT_TERMINATED) ist kein Fehler. Mandate und Zahlungsarten bleiben unberührt (Regel 3).
 */
export async function setShopifyStatus(
  admin: AdminClient,
  contractGid: string,
  action: ContractStatusAction,
): Promise<{ done: boolean; note?: string }> {
  const name = STATUS_MUTATION[action];
  const r = await admin.graphql<Record<string, { userErrors: (UserError & { code?: string })[] }>>(
    /* GraphQL */ `
      mutation AboContractStatus($id: ID!) {
        ${name}(subscriptionContractId: $id) {
          contract {
            id
            status
          }
          userErrors {
            code
            message
          }
        }
      }
    `,
    { id: contractGid },
  );
  const errors = r[name]?.userErrors ?? [];
  if (errors.some((e) => e.code === "CONTRACT_TERMINATED"))
    return { done: false, note: "Vertrag in Shopify schon beendet" };
  check(errors, `Status ${action}`);
  return { done: true };
}

const PAYMENT_METHOD = /* GraphQL */ `
  query AboPaymentMethod($id: ID!) {
    subscriptionContract(id: $id) {
      customerPaymentMethod {
        id
      }
    }
  }
`;

const SEND_UPDATE = /* GraphQL */ `
  mutation AboPaymentUpdate($id: ID!) {
    customerPaymentMethodSendUpdateEmail(customerPaymentMethodId: $id) {
      customer {
        id
      }
      userErrors {
        message
      }
    }
  }
`;

/** Shopify schickt dem Kunden den Link „Zahlungsart aktualisieren“ (Konzept §2, Weg A) */
export async function sendPaymentUpdateEmail(
  admin: AdminClient,
  contractGid: string,
): Promise<{ sent: boolean; note?: string }> {
  const { subscriptionContract } = await admin.graphql<{
    subscriptionContract: { customerPaymentMethod: { id: string } | null } | null;
  }>(PAYMENT_METHOD, { id: contractGid });
  const id = subscriptionContract?.customerPaymentMethod?.id;
  if (!id) return { sent: false, note: "Keine Zahlungsart am Vertrag" };
  const r = await admin.graphql<{
    customerPaymentMethodSendUpdateEmail: { userErrors: UserError[] };
  }>(SEND_UPDATE, { id });
  check(r.customerPaymentMethodSendUpdateEmail.userErrors, "Update-Mail");
  return { sent: true };
}

const ORDER_STATE = /* GraphQL */ `
  query AboOrderState($id: ID!) {
    order(id: $id) {
      displayFinancialStatus
      totalOutstandingSet {
        shopMoney {
          amount
        }
      }
    }
  }
`;

const MANUAL_PAYMENT = /* GraphQL */ `
  mutation AboManualPayment($id: ID!, $method: String!, $processedAt: DateTime) {
    orderCreateManualPayment(id: $id, paymentMethodName: $method, processedAt: $processedAt) {
      order {
        id
        displayFinancialStatus
      }
      userErrors {
        code
        message
      }
    }
  }
`;

/**
 * Weg B: Bestellung in Shopify für eine beim Anbieter bezahlte Lieferung anlegen (Konzept §2,
 * Punkt 2): Billing Attempt mit SKIP_PAYMENT_AND_CREATE_UNPAID_ORDER, Schlüssel einer je Zyklus.
 * Danach (sofort oder per Webhook) Zahlung eintragen und `payment-ok` setzen.
 * Abo-App: Die Bestellung entsteht erst nach der Zahlung beim Anbieter, nicht davor –
 * ENTSCHEIDUNGEN Nr. 24.
 */
export async function createProviderOrder(
  admin: AdminClient,
  tx: Tx,
  shopId: string,
  request: { contractId: string; cycle: number },
  now = new Date(),
): Promise<Record<string, unknown>> {
  const ctx = await getCycle(tx, request);
  if (!ctx) return { note: "Zyklus unbekannt" };
  const { contract, cycle } = ctx;
  if (cycle.status !== "paid") return { note: `Zyklus ist ${cycle.status}` };
  if (cycle.orderSyncedAt)
    return { note: "Bestellung schon angelegt", order: cycle.shopifyOrderGid };
  if (!contract.shopifyContractGid) return { note: "Kein Vertrag in Shopify" };
  if (cycle.shopifyOrderGid)
    return finishProviderOrder(admin, tx, shopId, request, cycle.shopifyOrderGid, now);

  if (needsPrepaidSwitch(ctx)) {
    const details = await switchPrepaidToDelivery(admin, ctx);
    await markPrepaidSwitched(tx, shopId, contract.id, now, details);
  }
  const r = await admin.graphql<{
    subscriptionBillingAttemptCreate: {
      subscriptionBillingAttempt: ShopifyAttempt | null;
      userErrors: UserError[];
    };
  }>(ATTEMPT_CREATE, {
    contractId: contract.shopifyContractGid,
    input: {
      idempotencyKey: orderKey(request),
      originTime: cycle.dueAt.toISOString(),
      paymentProcessingPolicy: "SKIP_PAYMENT_AND_CREATE_UNPAID_ORDER",
    },
  });
  const created = r.subscriptionBillingAttemptCreate;
  check(created.userErrors, "Bestellung in Shopify");
  if (!created.subscriptionBillingAttempt) throw new Error("Bestellung in Shopify: kein Versuch");
  await noteAttempt(tx, { ...request, attempt: 0 }, created.subscriptionBillingAttempt.id);
  return applyOrderAttempt(admin, tx, shopId, request, created.subscriptionBillingAttempt, now);
}

async function applyOrderAttempt(
  admin: AdminClient,
  tx: Tx,
  shopId: string,
  request: { contractId: string; cycle: number },
  attempt: ShopifyAttempt,
  now: Date,
): Promise<Record<string, unknown>> {
  const outcome = interpretAttempt(attempt);
  if (outcome.kind === "pending") return { order: "pending", attempt: attempt.id };
  if (outcome.kind === "failed" || !outcome.orderGid)
    // z. B. Bestand: Der Kunde hat bezahlt – nicht aufgeben, der Planer versucht es erneut
    throw new Error(
      `Bestellung in Shopify nicht angelegt: ${outcome.kind === "failed" ? outcome.reason : "ohne Bestellung"}`,
    );
  return finishProviderOrder(admin, tx, shopId, request, outcome.orderGid, now);
}

/** Zahlung an der Bestellung eintragen (nur wenn noch offen) und `payment-ok` setzen */
export async function finishProviderOrder(
  admin: AdminClient,
  tx: Tx,
  shopId: string,
  request: { contractId: string; cycle: number },
  orderGid: string,
  now = new Date(),
): Promise<Record<string, unknown>> {
  const ctx = await getCycle(tx, request);
  if (!ctx) return { note: "Zyklus unbekannt" };
  if (ctx.cycle.orderSyncedAt) return { note: "Bestellung schon fertig", order: orderGid };
  const provider = ctx.contract.billingProvider;
  const method = provider === "shopify" ? "Shopify" : PAYMENT_METHOD_NAMES[provider];

  const { order } = await admin.graphql<{
    order: {
      displayFinancialStatus: string | null;
      totalOutstandingSet: { shopMoney: { amount: string } } | null;
    } | null;
  }>(ORDER_STATE, { id: orderGid });
  if (!order) throw new Error(`Bestellung ${orderGid} nicht gefunden`);
  const outstanding = Math.round(Number(order.totalOutstandingSet?.shopMoney.amount ?? "0") * 100);
  const details: Record<string, unknown> = { method };
  if (order.displayFinancialStatus !== "PAID" && outstanding > 0) {
    // Ohne Betrag: trägt den offenen Betrag ein (Teilbeträge nur mit Plus)
    const r = await admin.graphql<{
      orderCreateManualPayment: { userErrors: UserError[] };
    }>(MANUAL_PAYMENT, {
      id: orderGid,
      method,
      processedAt: (ctx.cycle.paidAt ?? now).toISOString(),
    });
    check(r.orderCreateManualPayment.userErrors, "Zahlung eintragen");
    details.recorded = outstanding;
    // Abweichung zwischen Bestellung in Shopify und Abbuchung beim Anbieter: für den Abgleich (A10)
    if (outstanding !== ctx.cycle.amount)
      details.mismatch = { shopify: outstanding, charged: ctx.cycle.amount };
  }
  await tagPaymentOk(admin, orderGid);
  // A8: übrige Bestell-Tags für easyDHL, mit dem Abo (Geschenk, Abonnent)
  await enqueueJob(tx, {
    shopId,
    type: ORDER_TAGS_JOB,
    payload: { orderGid, contractId: request.contractId },
  });
  // Nächster Termin am Vertrag (nach der Bestellung, wie bei Weg A); beendete Abos haben keinen
  const { contract } = ctx;
  if (
    contract.nextBillingAt &&
    contract.shopifyContractGid &&
    (contract.status === "active" || contract.status === "cancelled")
  ) {
    await setNextBillingDate(admin, contract.shopifyContractGid, contract.nextBillingAt);
    details.nextBillingAt = contract.nextBillingAt.toISOString();
  }
  await markOrderSynced(tx, shopId, request, orderGid, now, details);
  return { order: orderGid, ...details };
}
