import { sql } from "drizzle-orm";
import { boolean, check, pgTable, primaryKey, text } from "drizzle-orm/pg-core";
import { createdAt, shopId, updatedAt } from "./columns.js";
import { billingProviderEnum } from "./subscriptions.js";

/**
 * Zugang der App bei einem Zahlungsanbieter für Weg B (Sprint A5): Adyen, GoCardless, PayPal
 * direkt. Die Zugangsdaten liegen als JSON verschlüsselt (secret-box, Kontext
 * „provider_accounts:<shopId>:<provider>“), damit ein Datenbank-Abzug sie nicht verrät.
 */
export const providerAccounts = pgTable(
  "provider_accounts",
  {
    shopId: shopId(),
    provider: billingProviderEnum().notNull(),
    credentialsEncrypted: text().notNull(),
    /** Testumgebung des Anbieters (Adyen Test, GoCardless Sandbox, PayPal Sandbox) */
    sandbox: boolean().notNull().default(true),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    primaryKey({ columns: [t.shopId, t.provider] }),
    check("provider_accounts_not_shopify", sql`${t.provider} <> 'shopify'`),
  ],
);
