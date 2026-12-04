import { index, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { createdAt, shopId } from "./columns.js";

/**
 * Eingegangene Shopify-Webhooks. Der Primärschlüssel ist X-Shopify-Webhook-Id: Shopify stellt
 * denselben Webhook mehrfach zu, ein zweiter Eintrag scheitert am Schlüssel → idempotent.
 */
export const webhookEvents = pgTable(
  "webhook_events",
  {
    id: text().primaryKey(),
    shopId: shopId(),
    topic: text().notNull(),
    receivedAt: createdAt(),
    processedAt: timestamp({ withTimezone: true }),
  },
  (t) => [index().on(t.shopId, t.receivedAt)],
);
