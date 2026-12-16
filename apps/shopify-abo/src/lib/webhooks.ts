import {
  enqueueJob,
  findShopIdByDomain,
  markUninstalled,
  markWebhookProcessed,
  recordWebhook,
  withShop,
} from "@bnz-abo/db";
import { db } from "./db";
import { env } from "./env";
import { verifyWebhookHmac } from "./shopify/webhook-hmac";

export const WEBHOOK_JOB = "webhook";

export type WebhookOutcome = "invalid" | "unknown-shop" | "duplicate" | "accepted";

/**
 * Webhook annehmen (CLAUDE.md Regel 4): HMAC prüfen, Zustellung vermerken (idempotent über
 * X-Shopify-Webhook-Id), Arbeit als Job einreihen. Nur app/uninstalled wird sofort erledigt, damit
 * das Token nicht weiter benutzt wird.
 */
export async function acceptWebhook(headers: Headers, rawBody: string): Promise<WebhookOutcome> {
  if (!verifyWebhookHmac(rawBody, headers.get("x-shopify-hmac-sha256"), env().SHOPIFY_API_SECRET))
    return "invalid";

  const topic = headers.get("x-shopify-topic") ?? "";
  const domain = headers.get("x-shopify-shop-domain") ?? "";
  const webhookId = headers.get("x-shopify-webhook-id") ?? headers.get("x-shopify-event-id") ?? "";
  if (!topic || !domain || !webhookId) return "invalid";

  const shop = await findShopIdByDomain(db(), domain);
  // Unbekannter Shop (z. B. shop/redact lange nach dem Löschen): annehmen, nichts tun
  if (!shop) return "unknown-shop";

  return withShop(db(), shop.id, async (tx) => {
    const isNew = await recordWebhook(tx, { id: webhookId, shopId: shop.id, topic });
    if (!isNew) return "duplicate";
    if (topic === "app/uninstalled") {
      await markUninstalled(tx, shop.id);
      await markWebhookProcessed(tx, webhookId);
    } else {
      await enqueueJob(tx, {
        shopId: shop.id,
        type: WEBHOOK_JOB,
        payload: { topic, webhookId, shop: domain, body: JSON.parse(rawBody) as unknown },
      });
    }
    return "accepted";
  });
}
