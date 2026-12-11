import {
  enqueueJob,
  eq,
  getPlan,
  listPlanProducts,
  markPlanSynced,
  planTerms,
  redactCustomer,
  shops,
  type ClaimedJob,
  type Tx,
} from "@bnz-abo/db";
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
import { WEBHOOK_JOB } from "@/lib/webhooks";
import { z } from "zod";

/** customers/redact: Shopify schickt die Kunden-ID als Zahl, die E-Mail kann fehlen. */
const redactBody = z.object({
  customer: z.object({
    id: z.union([z.number(), z.string()]).nullish(),
    email: z.string().nullish(),
  }),
});

const contractBody = z.object({
  admin_graphql_api_id: z.string().startsWith("gid://shopify/SubscriptionContract/"),
});

const giftPayload = z.object({
  orderGid: z.string().startsWith("gid://shopify/Order/"),
  variantId: z.string().startsWith("gid://shopify/ProductVariant/"),
  quantity: z.number().int().min(1).max(99),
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
 * Webhooks nach Thema. A1: Pflicht-Webhooks (DSGVO). Die Abo-Themen (subscription_contracts/*,
 * subscription_billing_attempts/*, orders/*) bekommen ab A4 ihre Handler.
 */
async function handleWebhook(job: ClaimedJob, tx: Tx): Promise<HandlerResult> {
  const topic = String(job.payload.topic ?? "");
  switch (topic) {
    case "shop/redact":
      // 48 h nach der Deinstallation: alle Daten des Shops löschen (Fremdschlüssel mit CASCADE)
      await tx.delete(shops).where(eq(shops.id, job.shopId));
      return { result: { deleted: "shop" } };
    case "customers/data_request":
      // TODO A6: Auskunft aus Verträgen zusammenstellen und an den Händler schicken.
      return { result: { note: "Auskunft folgt in A6" }, clearPayload: true };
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

export const HANDLERS: Record<string, Handler> = {
  [WEBHOOK_JOB]: handleWebhook,
  [PLAN_SYNC_JOB]: handlePlanSync,
  [FIRST_ORDER_GIFT_JOB]: handleFirstOrderGift,
  [STOREFRONT_CONFIG_JOB]: handleStorefrontConfig,
};
