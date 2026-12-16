import { markWebhookProcessed } from "@bnz-abo/db";
import type { Handler } from "./handlers";

/**
 * Webhook-Jobs (Shopify und Zahlungsanbieter): nach getaner Arbeit die Zustellung in
 * webhook_events als verarbeitet vermerken – in derselben Transaktion, schlägt der Job fehl,
 * bleibt processed_at leer. Die Kennung steht im Payload (`webhookId`); nach shop/redact ist die
 * Zeile schon gelöscht, das Update trifft dann nichts.
 */
export function markingProcessed(handler: Handler): Handler {
  return async (job, tx) => {
    const out = await handler(job, tx);
    const id = job.payload.webhookId;
    if (typeof id === "string" && id) await markWebhookProcessed(tx, id);
    return out;
  };
}
