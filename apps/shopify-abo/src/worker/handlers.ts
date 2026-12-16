import {
  CHARGE_JOB,
  CONTRACT_STATUS_JOB,
  MAIL_SEND_JOB,
  ensureMailSendJob,
  PAYMENT_UPDATE_JOB,
  PROVIDER_EVENT_JOB,
  PROVIDER_ORDER_JOB,
  answerDataRequest,
  enqueueJob,
  getProviderAccount,
  eq,
  getContract,
  getPlan,
  mirrorShopifyStatus,
  planRenewals,
  listPlanProducts,
  markPlanSynced,
  planTerms,
  redactCustomer,
  shops,
  type ClaimedJob,
  type Tx,
} from "@bnz-abo/db";
import { applyProviderEvent, chargeProviderCycle } from "@/lib/billing/provider-billing";
import { providerClient, ProviderError } from "@/lib/billing/providers";
import { PROVIDER_NAMES } from "@/lib/billing/providers/credentials";
import {
  chargeCycle,
  createProviderOrder,
  sendPaymentUpdateEmail,
  setShopifyStatus,
  syncAttempt,
} from "@/lib/billing/shopify-billing";
import { PLANNER_JOB } from "@/lib/billing/jobs";
import { FIRST_ORDER_GIFT_JOB, addFirstOrderGift } from "@/lib/contracts/first-order-gift";
import { onboardContract } from "@/lib/contracts/onboard";
import { keyring } from "@/lib/db";
import { PLAN_SYNC_JOB } from "@/lib/plans/jobs";
import {
  STOREFRONT_CONFIG_JOB,
  buildStorefrontConfig,
  enqueueStorefrontConfig,
  publishStorefrontConfig,
} from "@/lib/storefront/config";
import { syncPlan } from "@/lib/plans/sync";
import { offlineAdmin } from "@/lib/shopify/auth";
import { PORTAL_SYNC_JOB, portalSyncPayload, runPortalSync } from "@/lib/portal/shopify-sync";
import { ADMIN_BULK_JOB, REFUND_JOB, bulkPayload, runBulk, runRefund } from "@/lib/admin/jobs";
import {
  MIGRATION_REFS_JOB,
  MIGRATION_SHOPIFY_JOB,
  MIGRATION_UNDO_JOB,
  migrationPayload,
  runMigrationRefs,
  runMigrationShopify,
  runMigrationUndo,
} from "@/lib/migration/jobs";
import {
  RECONCILE_JOB,
  RECONCILE_MANUAL_JOB,
  reconcilePayload,
  runReconcile,
} from "@/lib/reconcile/jobs";
import { COOL_VOUCHER_JOB, coolVoucherPayload, runCoolVouchers } from "@/lib/orders/cool";
import { ORDER_TAGS_JOB, orderTagsPayload, runOrderTags } from "@/lib/orders/order-tags";
import { WEBHOOK_JOB } from "@/lib/webhooks";
import { mailShop, sendPendingMails } from "@/lib/mail/outbox";
import { sendMail, smtpConfigured } from "@/lib/mail/smtp";
import { markingProcessed } from "./webhook-processed";
import { z } from "zod";

/** customers/redact: Shopify schickt die Kunden-ID als Zahl, die E-Mail kann fehlen. */
const redactBody = z.object({
  customer: z.object({
    id: z.union([z.number(), z.string()]).nullish(),
    email: z.string().nullish(),
  }),
});

/** customers/data_request: Kunden-ID als Zahl, E-Mail kann fehlen, Kennung der Anfrage */
const dataRequestBody = z.object({
  customer: z.object({
    id: z.union([z.number(), z.string()]).nullish(),
    email: z.string().nullish(),
  }),
  data_request: z.object({ id: z.union([z.number(), z.string()]) }).nullish(),
});

const contractBody = z.object({
  admin_graphql_api_id: z.string().startsWith("gid://shopify/SubscriptionContract/"),
});

const attemptBody = z.object({
  admin_graphql_api_id: z.string().startsWith("gid://shopify/SubscriptionBillingAttempt/"),
});

const chargePayload = z.object({
  contractId: z.uuid(),
  cycle: z.number().int().min(1),
  attempt: z.number().int().min(1),
});

const statusPayload = z.object({
  contractId: z.uuid(),
  action: z.enum(["pause", "fail", "cancel", "activate"]),
});

const contractPayload = z.object({ contractId: z.uuid() });

const orderPayload = z.object({ contractId: z.uuid(), cycle: z.number().int().min(1) });

const externalProvider = z.enum(["adyen", "gocardless", "paypal_direct"]);

const eventPayload = z.object({
  provider: externalProvider,
  event: z.object({
    id: z.string(),
    type: z.string(),
    kind: z.enum(["paid", "failed", "chargeback", "ignore"]),
    paymentId: z.string().nullable(),
    key: z.string().nullable(),
    code: z.string().nullable(),
    reason: z.string(),
  }),
});

const CONTRACT_STATUS_QUERY = /* GraphQL */ `
  query AboContractStatus($id: ID!) {
    subscriptionContract(id: $id) {
      status
      nextBillingDate
    }
  }
`;

const giftPayload = z.object({
  orderGid: z.string().startsWith("gid://shopify/Order/"),
  variantId: z.string().startsWith("gid://shopify/ProductVariant/"),
  quantity: z.number().int().min(1).max(99),
});

const orderBody = z.object({
  admin_graphql_api_id: z.string().regex(/^gid:\/\/shopify\/Order\/\d+$/),
});

async function shopDomain(tx: Tx, shopId: string): Promise<string> {
  const [shop] = await tx.select({ domain: shops.domain }).from(shops).where(eq(shops.id, shopId));
  if (!shop) throw new Error("Shop fehlt");
  return shop.domain;
}

export interface HandlerResult {
  result?: Record<string, unknown>;
  /** Eingangsdaten nach Erfolg löschen (Kundendaten aus Webhooks) */
  clearPayload?: boolean;
}

/** Ein Handler läuft im Shop-Kontext (tx) des Jobs. */
export type Handler = (job: ClaimedJob, tx: Tx) => Promise<HandlerResult>;

/**
 * Webhooks nach Thema: Pflicht-Webhooks (DSGVO), Abschluss (A3), Ergebnisse der Abbuchung und
 * Statusänderungen in Shopify (A4).
 */
async function handleWebhook(job: ClaimedJob, tx: Tx): Promise<HandlerResult> {
  const topic = String(job.payload.topic ?? "");
  switch (topic) {
    case "shop/redact":
      // 48 h nach der Deinstallation: alle Daten des Shops löschen (Fremdschlüssel mit CASCADE)
      await tx.delete(shops).where(eq(shops.id, job.shopId));
      return { result: { deleted: "shop" } };
    case "customers/data_request": {
      // Auskunft an die Adresse des Händlers (alertEmail); er antwortet dem Kunden
      const body = dataRequestBody.parse(job.payload.body);
      const result = await answerDataRequest(tx, job.shopId, {
        requestId: String(body.data_request?.id ?? job.id),
        customerGid: body.customer.id == null ? null : `gid://shopify/Customer/${body.customer.id}`,
        email: body.customer.email ?? null,
      });
      if (!result.mailedTo)
        console.warn(
          `[data_request] ${String(job.payload.shop)}: keine Adresse für Warnungen hinterlegt – Auskunft bitte im Job-Ergebnis nachsehen`,
        );
      return { result: { ...result }, clearPayload: true };
    }
    case "customers/redact": {
      const { customer } = redactBody.parse(job.payload.body);
      const result = await redactCustomer(tx, job.shopId, {
        customerGid: customer.id == null ? null : `gid://shopify/Customer/${customer.id}`,
        email: customer.email ?? null,
      });
      if (result.kept.length > 0)
        console.warn(
          `[redact] ${String(job.payload.shop)}: laufende Abos ${result.kept.join(", ")} nicht gelöscht – bitte prüfen`,
        );
      return { result: { ...result }, clearPayload: true };
    }
    case "subscription_contracts/create": {
      const { admin_graphql_api_id: gid } = contractBody.parse(job.payload.body);
      const admin = await offlineAdmin(await shopDomain(tx, job.shopId));
      const result = await onboardContract(admin, tx, job.shopId, gid, keyring());
      if (result.status === "created" && result.gift) {
        await enqueueJob(tx, {
          shopId: job.shopId,
          type: FIRST_ORDER_GIFT_JOB,
          payload: { ...result.gift, contractId: result.contractId },
        });
      }
      return { result: { ...result }, clearPayload: true };
    }
    case "subscription_billing_attempts/success":
    case "subscription_billing_attempts/failure":
    case "subscription_billing_attempts/challenged": {
      // Ergebnis nicht aus dem Body lesen, sondern beim Versuch nachfragen – derselbe Weg wie die
      // Nachfrage des Planers, und unabhängig vom Format des Webhooks.
      const { admin_graphql_api_id: gid } = attemptBody.parse(job.payload.body);
      const admin = await offlineAdmin(await shopDomain(tx, job.shopId));
      return { result: await syncAttempt(admin, tx, job.shopId, gid), clearPayload: true };
    }
    case "subscription_contracts/update": {
      const { admin_graphql_api_id: gid } = contractBody.parse(job.payload.body);
      const admin = await offlineAdmin(await shopDomain(tx, job.shopId));
      const { subscriptionContract: c } = await admin.graphql<{
        subscriptionContract: { status: string; nextBillingDate: string | null } | null;
      }>(CONTRACT_STATUS_QUERY, { id: gid });
      if (!c) return { result: { note: "Vertrag nicht gefunden" }, clearPayload: true };
      const change = await mirrorShopifyStatus(tx, job.shopId, {
        contractGid: gid,
        status: c.status,
        nextBillingDate: c.nextBillingDate,
      });
      return { result: { status: c.status, change }, clearPayload: true };
    }
    case "orders/create":
    case "orders/paid": {
      // Bestell-Tags und Cool-Gutscheine (A8) als eigener Job, nur mit der Bestell-ID
      const { admin_graphql_api_id: orderGid } = orderBody.parse(job.payload.body);
      await enqueueJob(tx, { shopId: job.shopId, type: ORDER_TAGS_JOB, payload: { orderGid } });
      return { result: { orderGid }, clearPayload: true };
    }
    default:
      return { result: { note: `noch kein Handler für ${topic}` }, clearPayload: true };
  }
}

/** Plan nach Shopify übertragen; Fehler werden am Plan vermerkt und der Job wiederholt. */
async function handlePlanSync(job: ClaimedJob, tx: Tx): Promise<HandlerResult> {
  const planId = String(job.payload.planId ?? "");
  const plan = await getPlan(tx, planId);
  if (!plan) return { result: { note: "Plan gelöscht" } };
  const domain = await shopDomain(tx, job.shopId);
  // Inaktiv: Gruppe bleibt in Shopify, hängt aber an keinem Produkt – im Checkout nicht kaufbar
  const products = plan.active ? await listPlanProducts(tx, planId) : [];
  try {
    const result = await syncPlan(await offlineAdmin(domain), {
      id: plan.id,
      terms: planTerms(plan),
      position: plan.position,
      shopifyGroupGid: plan.shopifyGroupGid,
      shopifyPlanGid: plan.shopifyPlanGid,
      productGids: products.flatMap((p) => (p.productGid ? [p.productGid] : [])),
      variantGids: products.flatMap((p) => (p.variantGid ? [p.variantGid] : [])),
    });
    await markPlanSynced(tx, planId, result);
    // Produkt-Block braucht die (neue) Selling-Plan-ID
    await enqueueStorefrontConfig(tx, job.shopId);
    return { result };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await markPlanSynced(tx, planId, { error: message });
    throw error;
  }
}

/** Gratis-Artikel per Order-Edit in die Erstbestellung */
async function handleFirstOrderGift(job: ClaimedJob, tx: Tx): Promise<HandlerResult> {
  const gift = giftPayload.parse(job.payload);
  const result = await addFirstOrderGift(
    await offlineAdmin(await shopDomain(tx, job.shopId)),
    gift,
  );
  return { result };
}

/** Ausgaben und Plan-Merkmale ins App-Metafeld für den Produkt-Block */
async function handleStorefrontConfig(job: ClaimedJob, tx: Tx): Promise<HandlerResult> {
  const config = await buildStorefrontConfig(tx);
  await publishStorefrontConfig(await offlineAdmin(await shopDomain(tx, job.shopId)), config);
  return { result: { editions: config.editions.length, plans: Object.keys(config.plans).length } };
}

/** Planer der Abrechnung (stündlich je Shop, Konzept §6) */
async function handlePlanner(job: ClaimedJob, tx: Tx): Promise<HandlerResult> {
  const r = await planRenewals(tx, job.shopId);
  // Viele Abos am selben Tag (8.000 am 14.): gleich mit dem nächsten Block weitermachen
  if (r.more) await enqueueJob(tx, { shopId: job.shopId, type: PLANNER_JOB, payload: {} });
  return {
    result: {
      created: r.created,
      reminders: r.reminders,
      ended: r.ended,
      charges: r.charges.length,
      stale: r.stale.length,
      orders: r.orders,
      blocked: r.blocked,
      more: r.more,
    },
  };
}

/** Client beim Anbieter mit dem Zugang des Shops; fehlt er, wiederholt der Job später */
async function providerFor(tx: Tx, shopId: string, kind: z.infer<typeof externalProvider>) {
  const account = await getProviderAccount(tx, shopId, kind, keyring());
  if (!account)
    throw new ProviderError(
      `Zugang für ${PROVIDER_NAMES[kind]} fehlt (Einstellungen → Zahlungsanbieter)`,
    );
  return providerClient(account);
}

/** Abbuchung eines Zyklus: Weg A über einen Billing Attempt, Weg B beim Anbieter */
async function handleCharge(job: ClaimedJob, tx: Tx): Promise<HandlerResult> {
  const request = chargePayload.parse(job.payload);
  const contract = await getContract(tx, request.contractId);
  if (!contract) return { result: { note: "Abo gelöscht" } };
  const admin = await offlineAdmin(await shopDomain(tx, job.shopId));
  if (contract.billingProvider === "shopify")
    return { result: await chargeCycle(admin, tx, job.shopId, request) };
  const kind = contract.billingProvider;
  const provider = await providerFor(tx, job.shopId, kind);
  return {
    result: await chargeProviderCycle(
      { admin, provider, providerKind: kind, keyring: keyring() },
      tx,
      job.shopId,
      request,
    ),
  };
}

/** Weg B: Bestellung in Shopify zur Zahlung beim Anbieter */
async function handleProviderOrder(job: ClaimedJob, tx: Tx): Promise<HandlerResult> {
  const request = orderPayload.parse(job.payload);
  const admin = await offlineAdmin(await shopDomain(tx, job.shopId));
  return { result: await createProviderOrder(admin, tx, job.shopId, request) };
}

/** Weg B: geprüftes Ereignis aus dem Webhook eines Anbieters */
async function handleProviderEvent(job: ClaimedJob, tx: Tx): Promise<HandlerResult> {
  const { provider: kind, event } = eventPayload.parse(job.payload);
  const provider = await providerFor(tx, job.shopId, kind);
  const admin = await offlineAdmin(await shopDomain(tx, job.shopId));
  return {
    result: {
      event: event.type,
      ...(await applyProviderEvent({ admin, provider, providerKind: kind }, tx, job.shopId, event)),
    },
  };
}

/** Status in Shopify nachziehen (Pause nach Fehlschlag, Ende nach Kündigung, Fortsetzung) */
async function handleContractStatus(job: ClaimedJob, tx: Tx): Promise<HandlerResult> {
  const { contractId, action } = statusPayload.parse(job.payload);
  const contract = await getContract(tx, contractId);
  if (!contract?.shopifyContractGid) return { result: { note: "Kein Vertrag in Shopify" } };
  const admin = await offlineAdmin(await shopDomain(tx, job.shopId));
  return {
    result: { action, ...(await setShopifyStatus(admin, contract.shopifyContractGid, action)) },
  };
}

/** Änderung aus dem Kundenportal (Termin, Rabatt) in den Shopify-Vertrag */
async function handlePortalSync(job: ClaimedJob, tx: Tx): Promise<HandlerResult> {
  const request = portalSyncPayload.parse(job.payload);
  const admin = await offlineAdmin(await shopDomain(tx, job.shopId));
  return { result: { action: request.action, ...(await runPortalSync(admin, tx, request)) } };
}

/** Update-Mail „Zahlungsart aktualisieren“ von Shopify */
async function handlePaymentUpdate(job: ClaimedJob, tx: Tx): Promise<HandlerResult> {
  const { contractId } = contractPayload.parse(job.payload);
  const contract = await getContract(tx, contractId);
  if (!contract?.shopifyContractGid) return { result: { note: "Kein Vertrag in Shopify" } };
  const admin = await offlineAdmin(await shopDomain(tx, job.shopId));
  return { result: await sendPaymentUpdateEmail(admin, contract.shopifyContractGid) };
}

/** Massenaktion aus dem Admin (A7) */
async function handleAdminBulk(job: ClaimedJob, tx: Tx): Promise<HandlerResult> {
  const payload = bulkPayload.parse(job.payload);
  const result = await runBulk(tx, job.shopId, payload);
  return { result: { action: payload.bulk.action, ...result } };
}

/** Erstattung bei Weg B (A7) */
async function handleRefund(job: ClaimedJob, tx: Tx): Promise<HandlerResult> {
  return { result: await runRefund(tx, job, (kind) => providerFor(tx, job.shopId, kind)) };
}

/** Bestell-Tags für easyDHL, danach Cool-Gutscheine vormerken (A8) */
async function handleOrderTags(job: ClaimedJob, tx: Tx): Promise<HandlerResult> {
  const payload = orderTagsPayload.parse(job.payload);
  const admin = await offlineAdmin(await shopDomain(tx, job.shopId));
  return { result: await runOrderTags(admin, tx, job.shopId, payload) };
}

/** Cool-Gutscheine in Shopify anlegen, Mail wenn alle Codes einer Bestellung stehen (A8) */
async function handleCoolVouchers(job: ClaimedJob, tx: Tx): Promise<HandlerResult> {
  const payload = coolVoucherPayload.parse(job.payload);
  const admin = await offlineAdmin(await shopDomain(tx, job.shopId));
  return { result: await runCoolVouchers(admin, tx, job.shopId, payload) };
}

/** Umzug (A9): Abos eines Laufs in Shopify anlegen */
async function handleMigrationShopify(job: ClaimedJob, tx: Tx): Promise<HandlerResult> {
  const payload = migrationPayload.parse(job.payload);
  const admin = await offlineAdmin(await shopDomain(tx, job.shopId));
  return { result: await runMigrationShopify(admin, tx, job.shopId, payload, keyring()) };
}

/** Umzug (A9): Zahlungsreferenzen von Weg B beim Anbieter prüfen */
async function handleMigrationRefs(job: ClaimedJob, tx: Tx): Promise<HandlerResult> {
  const payload = migrationPayload.parse(job.payload);
  return {
    result: await runMigrationRefs(tx, job.shopId, payload, keyring(), (kind) =>
      providerFor(tx, job.shopId, kind),
    ),
  };
}

/** Täglicher Abgleich (A10): App ↔ Shopify ↔ Anbieter, nur lesen und melden */
async function handleReconcile(job: ClaimedJob, tx: Tx): Promise<HandlerResult> {
  const payload = reconcilePayload.parse({
    kind: job.type === RECONCILE_MANUAL_JOB ? "manual" : "daily",
  });
  const admin = await offlineAdmin(await shopDomain(tx, job.shopId));
  return {
    result: await runReconcile(admin, tx, job.shopId, payload, (kind) =>
      providerFor(tx, job.shopId, kind),
    ),
  };
}

/** Umzug (A9): Lauf zurücknehmen */
async function handleMigrationUndo(job: ClaimedJob, tx: Tx): Promise<HandlerResult> {
  const payload = migrationPayload.parse(job.payload);
  const admin = await offlineAdmin(await shopDomain(tx, job.shopId));
  return { result: await runMigrationUndo(admin, tx, job.shopId, payload) };
}

/** Ausgang verschicken (Entscheidung 55); ohne SMTP bleiben die Mails „pending“ */
async function handleMailSend(job: ClaimedJob, tx: Tx): Promise<HandlerResult> {
  if (!smtpConfigured()) return { result: { note: "Kein SMTP eingerichtet – Mails warten" } };
  const domain = await shopDomain(tx, job.shopId);
  const shop = await mailShop(domain, () => offlineAdmin(domain));
  const result = await sendPendingMails(tx, { send: sendMail, shop, now: new Date() });
  if (result.more) await ensureMailSendJob(tx, job.shopId);
  return { result: { ...result } };
}

export const HANDLERS: Record<string, Handler> = {
  [MAIL_SEND_JOB]: handleMailSend,
  [MIGRATION_SHOPIFY_JOB]: handleMigrationShopify,
  [MIGRATION_REFS_JOB]: handleMigrationRefs,
  [MIGRATION_UNDO_JOB]: handleMigrationUndo,
  [RECONCILE_JOB]: handleReconcile,
  [RECONCILE_MANUAL_JOB]: handleReconcile,
  [ORDER_TAGS_JOB]: handleOrderTags,
  [COOL_VOUCHER_JOB]: handleCoolVouchers,
  [ADMIN_BULK_JOB]: handleAdminBulk,
  [REFUND_JOB]: handleRefund,
  [PLANNER_JOB]: handlePlanner,
  [CHARGE_JOB]: handleCharge,
  [CONTRACT_STATUS_JOB]: handleContractStatus,
  [PAYMENT_UPDATE_JOB]: handlePaymentUpdate,
  [PORTAL_SYNC_JOB]: handlePortalSync,
  [PROVIDER_ORDER_JOB]: handleProviderOrder,
  [PROVIDER_EVENT_JOB]: markingProcessed(handleProviderEvent),
  [WEBHOOK_JOB]: markingProcessed(handleWebhook),
  [PLAN_SYNC_JOB]: handlePlanSync,
  [FIRST_ORDER_GIFT_JOB]: handleFirstOrderGift,
  [STOREFRONT_CONFIG_JOB]: handleStorefrontConfig,
};
