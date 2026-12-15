import { sql } from "drizzle-orm";
import {
  check,
  foreignKey,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { createdAt, shopId, updatedAt } from "./columns.js";
import { contracts } from "./subscriptions.js";

/*
 * Admin (A7). Quelle: wawisys packages/db/src/schema/subscription-contracts.ts (mail_templates,
 * Stand 03.12.2026). Abo-App: shop_id statt tenant_id; Erstattungen für Weg B neu.
 */

/**
 * Eigene Texte je Abo-Mail (abo-core MAIL_TEMPLATES): Betreff, Überschrift, Absatz davor und
 * danach. Leer = Standard. Was rechtlich nötig ist, bleibt fest im Code.
 */
export const mailTemplates = pgTable(
  "mail_templates",
  {
    shopId: shopId(),
    key: text().notNull(),
    subject: text().notNull().default(""),
    heading: text().notNull().default(""),
    intro: text().notNull().default(""),
    outro: text().notNull().default(""),
    updatedAt: updatedAt(),
  },
  (t) => [primaryKey({ columns: [t.shopId, t.key] })],
);

/**
 * Erstattung einer Abbuchung bei Weg B (Adyen, GoCardless, PayPal direkt). Weg A erstattet der
 * Händler in der Shopify-Bestellung. Die Kennung ist zugleich der Idempotenz-Schlüssel beim
 * Anbieter: Ein wiederholter Job erstattet nicht doppelt.
 *
 * pending = beauftragt, Job läuft; done = Anbieter hat angenommen; failed = abgelehnt
 */
export const refunds = pgTable(
  "refunds",
  {
    id: uuid().primaryKey().defaultRandom(),
    shopId: shopId(),
    contractId: uuid().notNull(),
    cycle: integer().notNull(),
    /** Cent */
    amount: integer().notNull(),
    reason: text().notNull().default(""),
    status: text().notNull().default("pending"),
    providerRefundId: text(),
    error: text(),
    /** Shopify-Mitarbeiter (Session-Token „sub“), null = unbekannt */
    staffId: text(),
    createdAt: createdAt(),
    finishedAt: timestamp({ withTimezone: true }),
  },
  (t) => [
    foreignKey({
      columns: [t.contractId, t.shopId],
      foreignColumns: [contracts.id, contracts.shopId],
      name: "refunds_contract_same_shop",
    }).onDelete("cascade"),
    index().on(t.contractId, t.cycle),
    check("refunds_values", sql`${t.amount} > 0 and ${t.status} in ('pending', 'done', 'failed')`),
  ],
);
