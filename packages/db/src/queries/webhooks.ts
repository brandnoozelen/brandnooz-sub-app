import { eq } from "drizzle-orm";
import type { Executor } from "../client.js";
import { webhookEvents } from "../schema/index.js";

/**
 * Webhook vermerken (im Shop-Kontext). `true` = neu, `false` = schon einmal zugestellt
 * (gleiche X-Shopify-Webhook-Id) → nichts mehr tun.
 */
export async function recordWebhook(
  tx: Executor,
  input: { id: string; shopId: string; topic: string },
): Promise<boolean> {
  const inserted = await tx
    .insert(webhookEvents)
    .values(input)
    .onConflictDoNothing({ target: webhookEvents.id })
    .returning({ id: webhookEvents.id });
  return inserted.length > 0;
}

export async function markWebhookProcessed(tx: Executor, id: string): Promise<void> {
  await tx.update(webhookEvents).set({ processedAt: new Date() }).where(eq(webhookEvents.id, id));
}
