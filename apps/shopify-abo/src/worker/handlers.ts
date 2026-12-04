import {
  eq,
  getPlan,
  listPlanProducts,
  markPlanSynced,
  planTerms,
  shops,
  type ClaimedJob,
  type Tx,
} from "@bnz-abo/db";
import { PLAN_SYNC_JOB } from "@/lib/plans/jobs";
import { syncPlan } from "@/lib/plans/sync";
import { offlineAdmin } from "@/lib/shopify/auth";
import { WEBHOOK_JOB } from "@/lib/webhooks";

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
      // Bis A2 speichert die App keine Kundendaten außer kurzzeitig in Webhook-Jobs.
      // TODO A6: Auskunft aus Verträgen zusammenstellen und an den Händler schicken.
      return { result: { note: "keine gespeicherten Kundendaten" }, clearPayload: true };
    case "customers/redact":
      // TODO A2: Kundendaten in Verträgen anonymisieren, sobald es sie gibt.
      return { result: { note: "keine gespeicherten Kundendaten" }, clearPayload: true };
    default:
      return { result: { note: `noch kein Handler für ${topic}` }, clearPayload: true };
  }
}

/** Plan nach Shopify übertragen; Fehler werden am Plan vermerkt und der Job wiederholt. */
async function handlePlanSync(job: ClaimedJob, tx: Tx): Promise<HandlerResult> {
  const planId = String(job.payload.planId ?? "");
  const plan = await getPlan(tx, planId);
  if (!plan) return { result: { note: "Plan gelöscht" } };
  const [shop] = await tx
    .select({ domain: shops.domain })
    .from(shops)
    .where(eq(shops.id, job.shopId));
  if (!shop) throw new Error("Shop fehlt");
  const products = await listPlanProducts(tx, planId);
  try {
    const result = await syncPlan(await offlineAdmin(shop.domain), {
      id: plan.id,
      terms: planTerms(plan),
      position: plan.position,
      shopifyGroupGid: plan.shopifyGroupGid,
      shopifyPlanGid: plan.shopifyPlanGid,
      productGids: products.flatMap((p) => (p.productGid ? [p.productGid] : [])),
      variantGids: products.flatMap((p) => (p.variantGid ? [p.variantGid] : [])),
    });
    await markPlanSynced(tx, planId, result);
    return { result };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await markPlanSynced(tx, planId, { error: message });
    throw error;
  }
}

export const HANDLERS: Record<string, Handler> = {
  [WEBHOOK_JOB]: handleWebhook,
  [PLAN_SYNC_JOB]: handlePlanSync,
};
